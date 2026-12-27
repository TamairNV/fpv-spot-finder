"""Fast checks on the bits that are easy to get subtly wrong. No network, no big data."""

import json

import numpy as np

from spotfinder import bandos, features, legal, parks, scoring
from spotfinder.export import os_grid_ref, tell_apart
from spotfinder.heights import Tile
from spotfinder.sources import lidar_wcs


def make_tile(ohm, trees=None, bld=None):
    n = ohm.shape[0]
    z = np.zeros((n, n), dtype=bool)
    return Tile(x0=0, y1=n, ohm=ohm.astype("float32"), trees=(ohm if trees is None else trees).astype("float32"),
                bldh=np.zeros((n, n), "float32"), bld=z if bld is None else bld, water=z.copy(),
                ways=np.zeros((n, n), "uint8"), porosity=None, lidar=z.copy())


def test_grid_ref_newcastle():
    assert os_grid_ref(424000, 564000) == "NZ240640"
    assert os_grid_ref(424567, 564321, digits=8) == "NZ24566432"


def test_spots_sharing_a_name_say_which_part():
    spot = lambda title, place="Hebburn": {"properties": {"title": title, "locality": place}}
    feats = [spot("Riverside Park"), spot("Riverside Park"), spot("Riverside Park"), spot("Town Moor", "Spital Tongues"),
             spot("By River Wear", "Brasside"), spot("By River Wear", "Durham")]
    tell_apart(feats, [(0, -400), (60, -250), (0, 600), (5000, 0), (9000, 0), (9000, 4000)])
    assert [f["properties"]["title"] for f in feats] == [
        "Riverside Park (south)", "Riverside Park (middle)", "Riverside Park (north)", "Town Moor",
        "By River Wear", "By River Wear"]  # a different place under the name tells those two apart already


def test_parse_lower_limits():
    assert legal.parse_lower_ft("SFC") == 0
    assert legal.parse_lower_ft("FL 45") == 4500
    assert legal.parse_lower_ft("2,000 FT ALT") == 2000
    assert legal.parse_lower_ft(None) == 0


def test_gap_between_two_tree_blocks_is_found():
    n, m = 1080, 40  # a 1 km tile plus the 40 m margin all round
    ohm = np.zeros((n, n))
    # two 10 m tall stands of trees, 6 m apart, in the middle of the tile
    ohm[500:530, 500:520] = 10
    ohm[500:530, 526:546] = 10
    cells, gaps, lone = features.analyse(make_tile(ohm), margin=m, size=1000)
    widths = [g[2] for g in gaps]
    assert any(4 <= w <= 8 for w in widths), widths
    assert all(g[3] >= features.GAP_MIN_FLANK for g in gaps)


def test_lone_tree_in_a_field():
    n, m = 1080, 40
    ohm = np.zeros((n, n))
    ohm[600:606, 300:306] = 12  # one 12 m tree, nothing else around
    cells, gaps, lone = features.analyse(make_tile(ohm), margin=m, size=1000)
    assert len(lone) == 1
    assert lone[0][2] == 12
    # and a tree inside a wood is not lone
    ohm[580:640, 280:330] = 12
    _, _, lone2 = features.analyse(make_tile(ohm), margin=m, size=1000)
    assert len(lone2) == 0


def test_window_or_keeps_every_bit():
    flags = np.zeros((5, 5), "int64")
    flags[1, 1] = legal.FLAG_FORESTRY
    flags[1, 2] = legal.FLAG_CROWDS
    out = scoring.win_or(flags, 1)
    assert out[2, 2] & legal.FLAG_FORESTRY and out[2, 2] & legal.FLAG_CROWDS
    assert out[4, 4] == 0


def test_pick_spots_respects_spacing():
    rng = np.random.default_rng(1)
    score = rng.random((60, 60))
    picked = scoring.pick_spots(score, np.ones_like(score, bool), spacing_m=400, n=30)
    pts = np.array(picked) * scoring.CELL
    d = np.sqrt(((pts[:, None] - pts[None]) ** 2).sum(-1))
    np.fill_diagonal(d, 1e9)
    assert d.min() > 400 - scoring.CELL
    assert picked[0] == tuple(np.unravel_index(score.argmax(), score.shape))


def test_pin_moves_onto_the_viaduct_next_door():
    score = np.zeros((40, 40))
    score[20, 20] = 1.0   # the best cell is the field...
    score[20, 25] = 0.96  # ...250 m from the viaduct, which is nearly as good
    viaduct = np.zeros_like(score, bool)
    viaduct[20, 25] = True
    everywhere = np.ones_like(score, bool)
    assert scoring.pick_spots(score, everywhere, spacing_m=400, n=1, anchor=viaduct) == [(20, 25)]
    score[20, 25] = 0.5   # much worse on the viaduct itself: the pin stays in the field
    assert scoring.pick_spots(score, everywhere, spacing_m=400, n=1, anchor=viaduct) == [(20, 20)]


def test_similarity_peaks_at_the_seed():
    rng = np.random.default_rng(2)
    p = scoring.PROFILES["cine85"]
    comps = {k: rng.random((40, 40)) for k in p.style_features}
    sim = scoring.similarity(comps, p, [(10, 10)], np.ones((40, 40), bool))
    assert np.unravel_index(sim.argmax(), sim.shape) == (10, 10)


def test_lidar_encoding_matches_the_shared_pack():
    first = np.full((1000, 1000), 110.0, "float32")
    last = np.full((1000, 1000), 104.0, "float32")
    dtm = np.full((1000, 1000), 100.0, "float32")
    first[0, 0] = np.nan
    out = lidar_wcs.encode(first, last, dtm)
    assert out["ndsm"][1, 1] == 40  # 10 m * 4
    assert out["porosity"][1, 1] == 24  # 6 m * 4
    assert out["ndsm"][0, 0] == lidar_wcs.NODATA_U8
    assert out["dtm2"].shape == (500, 500) and out["dtm2"][3, 3] == 100
    tall = lidar_wcs.encode(first + 100, last, dtm)
    assert tall["ndsm"][5, 5] == 254  # clipped at 63.5 m, 255 stays no-data


def test_two_seeds_are_matched_separately():
    p = scoring.PROFILES["cine85"]
    comps = {k: np.zeros((30, 30)) for k in p.style_features}
    comps["water"][5, 5] = 1.0  # one seed by the river
    comps["architecture"][20, 20] = 1.0  # one among buildings
    sim = scoring.similarity(comps, p, [[(5, 5)], [(20, 20)]], np.ones((30, 30), bool))
    assert sim[5, 5] == sim.max() and sim[20, 20] == sim.max()


def test_gap_counts_only_when_you_can_fly_through_it():
    n, m = 1080, 40
    ohm = np.zeros((n, n))
    ohm[500:530, 500:520] = 10
    ohm[500:530, 526:546] = 10  # a gap between two stands, open field both sides
    cells, gaps, _ = features.analyse(make_tile(ohm), margin=m, size=1000)
    assert cells["gaps"].sum() >= 1 and any(g[5] for g in gaps)
    # a clearing in the middle of a wood is a hole, not a line
    wood = np.full((n, n), 12.0)
    wood[500:506, 500:506] = 0
    cells2, gaps2, _ = features.analyse(make_tile(wood), margin=m, size=1000)
    assert cells2["gaps"].sum() == 0 and not any(g[5] for g in gaps2)


def test_tree_line_vs_wood_block():
    n, m = 1080, 40
    ohm = np.zeros((n, n))
    ohm[300:308, 200:400] = 10  # 200 m x 8 m tree line
    ohm[600:700, 600:700] = 10  # 100 m square wood
    cells, _, _ = features.analyse(make_tile(ohm), margin=m, size=1000)
    line = cells["treeline_m"][(300 - m) // 50, (300 - m) // 50]
    wood = cells["treeline_m"][(650 - m) // 50, (600 - m) // 50]
    assert line > 20 and wood == 0
    # west-facing edges: the wood's west side, not its east side
    assert cells["edge_w_m"][(650 - m) // 50, (600 - m) // 50] > 0
    assert cells["edge_w_m"][(650 - m) // 50, (699 - m) // 50] == 0


def _flat_cells(n=60):
    z = lambda v=0.0: np.full((n, n), v, dtype="float32")
    return {"elev": z(), "tall_frac": z(), "h_p90": z(), "open_frac": z(1.0), "water_frac": z(), "road_frac": z(),
            "bld_frac": z()}


def test_sunset_view_sees_a_hill_to_the_west_not_the_east():
    from spotfinder import derived

    cells = _flat_cells()
    cells["elev"][:, :10] = 200.0  # a big ridge along the west side
    hz = derived.sunset_view(cells)["sunset_horizon"]
    assert hz[30, 20] > 10          # just east of the ridge: the sunset is behind the hill
    assert hz[30, 59] < hz[30, 20]  # further away it sits lower
    cells2 = _flat_cells()
    cells2["elev"][:, 50:] = 200.0  # same ridge in the east doesn't matter for sunset, only sunrise
    view = derived.sunset_view(cells2)
    assert view["sunset_horizon"][30, 40] < 1 and view["sunrise_horizon"][30, 40] > 10


def test_open_room_grows_away_from_the_wood():
    from spotfinder import derived

    cells = _flat_cells(20)
    cells["open_frac"][:, 0] = 0.0  # a wood along the west edge
    room = derived.field_size(cells)["open_r_m"]
    assert room[10, 0] == 0 and room[10, 1] == 50 and room[10, 10] == 500


def test_why_points_add_up_to_the_score():
    from spotfinder import export

    p = scoring.PROFILES["freestyle5"]
    comp = {k: 0.5 for k in p.weights}
    stats = {k: 1 for k in ("gaps", "gaps_whoop", "lone_trees", "edge_m", "treeline_m", "open_pct", "tree_pct",
                            "bld_pct", "water_m", "bridge_m", "places", "hazard_m", "access_m", "road_busy_m",
                            "bando_m", "beach_m", "sea_m", "landmark_m", "west_edge_m")}
    stats.update(lone_h_max=10.0, open_r_m=100, max_height_m=12.0, relief_m=20.0, sunset_deg=1.0, sunrise_deg=1.0,
                 bld_h_max=0.0)
    sim = np.full((3, 3), 0.5)
    res = {"top": 0.4, "sim": sim}
    out = export.why(comp, p, stats, res, 1, 1)
    rule = scoring.rule_score({k: np.array(v) for k, v in comp.items()}, p)
    expected = 100 * ((1 - scoring.TASTE) * float(rule) / 0.4 + scoring.TASTE * 0.5)
    assert abs(sum(d["pts"] for d in out) - expected) < 1.5
    assert out[0]["pts"] >= out[-1]["pts"] and all(d["text"] for d in out)


def test_regions_config_is_sane():
    from spotfinder.config import load_regions

    regions = load_regions()
    assert "newcastle" in regions
    for r in regions.values():
        xmin, ymin, xmax, ymax = r.bbox
        assert xmin < xmax and ymin < ymax
        assert all(v % 1000 == 0 for v in r.bbox), f"{r.key}: keep boxes on whole km so LiDAR tiles line up"
        assert r.osm, f"{r.key}: list the Geofabrik extracts covering it"


def test_every_park_without_a_spot_gets_its_best_cell():
    grid = np.zeros((20, 20), dtype="int32")
    grid[2:6, 2:6] = 1    # park 1 already has a spot in it
    grid[10:16, 10:16] = 2  # park 2 has none
    grid[17:19, 0:2] = 3  # park 3 has nothing eligible
    eligible = np.ones((20, 20), dtype=bool)
    eligible[17:19, 0:2] = False
    score = np.zeros((20, 20))
    score[12, 13] = 0.9
    score[14, 14] = 0.5
    names = [("A", None), ("B", None), ("C", None)]
    assert parks.picks(grid, names, score, eligible, [(3, 3)], spacing_m=400) == [(12, 13)]
    # the best cell is too close to a spot just outside the park, so the next best in the park is used
    assert parks.picks(grid, names, score, eligible, [(3, 3), (9, 12)], spacing_m=400) == [(14, 14)]
    assert parks.name_at(grid, names, 12, 13) == "B" and parks.name_at(grid, names, 0, 0) is None


def test_only_real_derelict_buildings_are_bandos():
    # derelict, abandoned or disused buildings and works are
    assert bandos.is_bando({"building": "ruins"}) and bandos.is_bando({"building": "yes", "abandoned": "yes"})
    assert bandos.is_bando({"building": "industrial", "disused:man_made": "pumping_station"})
    assert bandos.is_bando({"building": "warehouse", "disused:military": "ammunition"})
    assert bandos.is_bando({"building": "yes", "building:condition": "ruinous"})
    # old land, pits and railways aren't, nor is a lighthouse that's a house now, nor one that's gone
    assert not bandos.is_bando({"building": "ruins", "demolished:building": "yes"})
    assert not bandos.is_bando({"abandoned:landuse": "quarry"})
    assert not bandos.is_bando({"historic": "mine"}) and not bandos.is_bando({"historic": "mine_shaft"})
    assert not bandos.is_bando({"abandoned:railway": "rail"})
    assert not bandos.is_bando({"abandoned:man_made": "spoil_heap"})
    assert not bandos.is_bando({"building": "residential", "disused:man_made": "lighthouse"})
    # monuments with keepers are left out; a listed building left to rot isn't
    assert bandos.heritage({"historic": "ruins", "designation": "scheduled_monument"})
    assert bandos.heritage({"historic": "ruins", "name": "Cliffords Fort"})
    assert bandos.heritage({"building": "ruins", "ruins": "yes", "name": "St Catherine's Chapel"})
    assert not bandos.heritage({"building": "abandoned", "name": "Ebenezer Methodist Church"})
    assert not bandos.heritage({"historic": "ruins", "ruins": "lime_kiln", "name": "Southwick Limekilns"})
    assert not bandos.heritage({"building": "yes", "disused": "yes", "listed_status": "Grade II"})


def test_viaducts_and_famous_bridges_by_their_own_names():
    from spotfinder.sources import osm

    plessey = {"bridge": "yes", "railway": "rail", "name": "East Coast Main Line", "bridge:name": "Plessey Viaduct",
               "wikidata": "Q26647008"}
    causey = {"bridge": "yes", "highway": "footway", "name": "Causey Arch", "listed_status": "Grade I"}
    line_only = {"bridge": "yes", "railway": "rail", "name": "Tanfield Railway", "wikidata": "Q7682581"}
    assert osm.is_viaduct(plessey) and osm.is_viaduct({"bridge": "viaduct"})
    assert not osm.is_viaduct(causey) and not osm.is_viaduct({"name": "Viaduct Road", "highway": "primary"})
    assert osm.famous_bridge(causey) and osm.famous_bridge(plessey)
    assert not osm.famous_bridge(line_only)  # the railway's Wikidata entry, not the bridge's
    assert not osm.famous_bridge({"bridge": "yes", "highway": "footway", "bridge:name": "Borough Road Footbridge",
                                  "wikidata": "Q118218739"})
    assert not osm.famous_bridge({"listed_status": "Grade II", "building": "yes"})  # not a bridge



def test_spot_names_say_where_not_what():
    from spotfinder.export import display_name, proper

    assert not any(proper({"name": n}) for n in ("Bandstand", "The Green", "Over 8 Play Area", "colliery", "Metro",
                                                  "5 A Side pitch", "Boating Lake"))
    assert all(proper({"name": n}) for n in ("West Park", "North Beach", "Clara Vale Memorial Garden", "Town Moor"))
    # OSM maps stretches of the Wear as just "Wear"
    assert display_name({"name": "Wear", "water": "river"}) == "River Wear"
    assert display_name({"name": "Ouseburn", "waterway": "river"}) == "Ouseburn"
    assert display_name({"name": "River Tyne", "waterway": "river"}) == "River Tyne"
    assert display_name({"name": "former Calders site", "landuse": "brownfield"}) == "Former Calders site"


def test_where_is_a_town_not_a_business_park():
    from spotfinder.export import is_place, place_cost

    # Penshaw Monument: Cox Green is a bit nearer, but it's in Penshaw
    assert place_cost({"place": "village"}, 1247) < place_cost({"place": "hamlet"}, 1175)
    assert not is_place({"name": "Swans Offshore Energy Park", "place": "locality"})
    assert not is_place({"name": "Middle Docks (Disused)", "place": "locality"})
    assert is_place({"name": "Lizard Point", "place": "locality"})
    assert is_place({"name": "Spring Gardens", "place": "suburb"})


def test_heroes_stand_up():
    from spotfinder.context import stands_up

    angel = {"name": "Angel of the North", "tourism": "artwork", "wikidata": "Q1325290"}
    assert stands_up(angel, up_m=19.8, area_m2=66)
    assert not stands_up(angel, up_m=0.0, area_m2=66)  # without LiDAR it's only a sculpture
    assert stands_up({"name": "Prudhoe Castle", "historic": "castle"}, area_m2=1004)
    assert stands_up({"name": "Northumberlandia", "historic": "geoglyph"}, up_m=0.0, area_m2=54184)  # a hill
    assert not stands_up({"name": "Disappearing Gun Turret", "historic": "monument"}, up_m=3.2, area_m2=136)
    assert stands_up({"name": "Column to Liberty", "historic": "monument"})  # a point: its name says so
    assert not stands_up({"name": "Charlton Memorial Fountain", "historic": "monument"})

def test_a_wartime_pillbox_is_not_mod_land():
    import geopandas as gpd
    from shapely.geometry import box

    from spotfinder import legal

    areas = gpd.GeoDataFrame({"tags": [
        {"building": "yes", "military": "bunker"},  # on St Mary's Island
        {"military": "bunker", "name": "Dawdon Blast Beach machine gun emplacement"},
        {"landuse": "military", "name": "Army Reserve Centre"},
        {"building": "yes", "military": "barracks"},
        {"landuse": "military", "military": "bunker"},  # a bunker on a base is still the base
    ]}, geometry=[box(0, 0, 10, 10)] * 5, crs="EPSG:27700")
    assert list(legal.classify_areas(areas)["military"]) == [False, False, True, True, True]


def test_heritage_owners_need_permission():
    import geopandas as gpd
    from shapely.geometry import box

    areas = gpd.GeoDataFrame({"tags": [
        {"historic": "castle", "name": "Prudhoe Castle", "operator": "English Heritage"},
        {"historic": "monument", "name": "West Backworth Medieval Settlement (English Heritage Scheduled Monument)"},
        {"historic": "monument", "name": "Penshaw Monument", "wikidata": "Q7164734"},  # NT, not tagged in OSM
        {"historic": "monument", "name": "Grey's Monument"},
        {"landuse": "forest", "name": "Chopwell Wood"},  # Forestry England, by its OSM id
    ], "osm_id": ["w1", "n2", "w3", "w4", "r11351599"]}, geometry=[box(0, 0, 10, 10)] * 5, crs="EPSG:27700")
    cls = legal.classify_areas(areas)
    assert list(cls["english_heritage"]) == [True, False, False, False, False]
    assert list(cls["national_trust"]) == [False, False, True, False, False]
    assert list(cls["forestry"]) == [False, False, False, False, True]


def test_a_country_park_is_recreation_whatever_its_tag():
    import geopandas as gpd
    from shapely.geometry import box

    from spotfinder.sources.osm import is_country_park

    tags = [
        {"leisure": "nature_reserve", "name": "Bolam Lake Country Park"},
        {"boundary": "protected_area", "name": "Waldridge Fell Country Park"},
        {"amenity": "parking", "name": "Plessey Woods Country Park"},
        {"landuse": "residential", "name": "Low Carrs Country Park"},  # static caravans
        {"leisure": "nature_reserve", "name": "Gosforth Park Nature Reserve"},
    ]
    assert [is_country_park(t) for t in tags] == [True, True, False, False, False]
    areas = gpd.GeoDataFrame({"tags": tags}, geometry=[box(0, 0, 10, 10)] * 5, crs="EPSG:27700")
    assert list(legal.classify_areas(areas)["recreational"]) == [True, True, False, False, False]


def test_council_land_flags_follow_the_council_and_the_owner():
    import geopandas as gpd
    from shapely.geometry import box

    here = lambda x, y: box(x, y, x + 10, y + 10)
    longsands, durham_city, newcastle = (436900, 570100), (427500, 542500), (424000, 566000)
    rows = [
        ({"natural": "beach", "name": "Longsands"}, longsands, legal.FLAG_COUNCIL_BAN),
        ({"leisure": "park"}, (430000, 569500), legal.FLAG_COUNCIL_BAN),
        ({"leisure": "park", "operator": "North Tyneside Council"}, (430000, 569500), legal.FLAG_COUNCIL_BAN),
        ({"leisure": "nature_reserve", "operator": "Natural History Society of Northumbria."}, (430000, 569500), 0),
        ({"leisure": "park", "access": "private"}, (430000, 569500), 0),
        ({"leisure": "pitch"}, (430000, 569500), 0),  # a club's or a school's as often as the council's
        ({"leisure": "park", "owner": "National Trust"}, durham_city, 0),  # has its own warning
        ({"landuse": "recreation_ground"}, durham_city, legal.FLAG_COUNCIL_LICENCE),
        ({"leisure": "park"}, newcastle, 0),  # no written policy found: say nothing
    ]
    for tags, xy, want in rows:
        areas = gpd.GeoDataFrame({"tags": [tags], "osm_id": ["w1"]}, geometry=[here(*xy)], crs="EPSG:27700")
        shape_, transform = (4, 4), legal.from_origin(xy[0] - 5, xy[1] + 15, 5, 5)
        got = legal.council_flags(areas, shape_, transform)
        assert int(np.bitwise_or.reduce(got.ravel())) == want, tags
        assert got.dtype == np.uint16


def test_every_flag_fits_the_lookup_image():
    assert sum(legal.FLAG_TEXT) < 1 << 16  # R and G of legal_lookup.png


def test_council_land_counts_as_needing_permission():
    flags = np.full((9, 9), legal.FLAG_COUNCIL_BAN, "float32")
    assert scoring.permission(flags, 2)[4, 4] == 1.0


def test_permission_by_share_of_the_spot():
    flags = np.zeros((9, 9), "float32")
    flags[4, 4] = legal.FLAG_NATIONAL_TRUST  # one monument cell in the middle
    flags[:, 7:] = legal.FLAG_GOLF | legal.FLAG_RAILWAY  # a golf course down one side, a railway along it
    flags[0, 0] = legal.FLAG_RAILWAY  # only a warning, not someone's permission
    perm = scoring.permission(flags, 2)
    assert 0 < perm[4, 4] < 0.5  # a monument you can take off beside
    assert perm[4, 8] == 1.0  # the middle of the golf course
    assert perm[0, 0] == perm[1, 1] == 0


def test_ruins_in_a_monuments_grounds_are_not_bandos():
    import geopandas as gpd
    from shapely.geometry import box

    from spotfinder import bandos

    areas = gpd.GeoDataFrame({"tags": [
        {"historic": "abbey", "designation": "scheduled_monument", "name": "Finchale Priory"},  # 0.7 ha of grounds
        {"boundary": "administrative", "designation": "civil_parish", "name": "Framwellgate Moor"},
        {"designation": "area_of_outstanding_natural_beauty"},  # a whole landscape
        {"leisure": "park"},
        {"building": "industrial", "abandoned": "yes"},
    ]}, geometry=[box(0, 0, 70, 100), box(0, 0, 4000, 3000), box(0, 0, 2000, 2000), box(0, 0, 50, 50),
                  box(0, 0, 30, 30)], crs="EPSG:27700")
    assert list(bandos.off_limits(areas).index) == [0, 3]


def test_bando_labels_say_what_it_was():
    assert bandos.kind({"building": "ruins"}) == "Ruins"
    assert bandos.kind({"building": "warehouse", "disused:military": "ammunition"}) == "Old military building"
    assert bandos.kind({"building": "industrial", "disused:man_made": "pumping_station"}) == "Old pumping station"
    assert bandos.kind({"building": "yes", "disused": "yes", "disused:amenity": "pub"}) == "Old pub"
    assert bandos.kind({"building": "industrial", "abandoned": "yes"}) == "Old factory"
    assert bandos.kind({"abandoned": "yes", "building": "apartments"}) == "Abandoned building"
    assert bandos._osm_url("w4048915") == "https://www.openstreetmap.org/way/4048915"
    assert bandos._osm_url("x1") is None


def test_lines_keep_off_homes_and_roads():
    from spotfinder import lines

    n = 200
    land = np.zeros((n, n), "uint8")
    land[:, :60] = 1  # houses and gardens down the left
    road = np.zeros((n, n), bool)
    road[150:154, :] = True
    d_road = __import__("scipy").ndimage.distance_transform_edt(~road)
    blocked = lines.keep_out(land, None, d_road, lines.FREESTYLE)
    nodes = lines.nodes_from([(100, 30, 6.0, 10.0, 40.0, True, 1.0), (100, 100, 6.0, 10.0, 40.0, True, 1.0),
                              (100, 140, 6.0, 10.0, 40.0, True, 1.0), (152, 120, 6.0, 10.0, 40.0, True, 1.0)],
                             [], np.zeros((n, n), bool), lines.FREESTYLE, blocked)
    assert sorted(nodes[:, 1].tolist()) == [100, 140]  # the garden gap and the one on the road are gone
    # a link across the road is blocked; one alongside it isn't
    nodes = np.array([[120, 100, lines.GAP, 1.0, 6], [180, 100, lines.GAP, 1.0, 6], [120, 150, lines.GAP, 1.0, 6]])
    nb = lines.links(nodes, np.zeros((n, n), "float32"), lines.FREESTYLE, blocked)
    assert nb[0] == [2]


def test_lines_keep_out_of_school_grounds():
    from spotfinder import lines
    from spotfinder.rasterize import INSTITUTION_CODE
    from spotfinder.sources.osm import is_institution

    land = np.zeros((50, 50), "uint8")
    land[:, 30:] = INSTITUTION_CODE  # Ryton Junior School's playing field
    blocked = lines.keep_out(land, None, None, lines.WHOOP)
    assert blocked[:, 30:].all() and not blocked[:, :30].any()
    assert is_institution({"amenity": "school", "name": "Ryton Junior School"})
    assert is_institution({"amenity": "hospital", "name": "Royal Victoria Infirmary"})
    assert not is_institution({"landuse": "recreation_ground"})


def test_lines_keep_off_working_railways():
    from spotfinder import lines
    from spotfinder.rasterize import RAILWAY_CODE
    from spotfinder.sources.osm import is_active_railway

    land = np.zeros((50, 50), "uint8")
    land[20:37, :] = RAILWAY_CODE  # the East Coast Main Line and 8 m either side
    blocked = lines.keep_out(land, None, None, lines.WHOOP)
    assert blocked[20:37].all() and not blocked[:20].any() and not blocked[37:].any()
    assert is_active_railway({"railway": "rail", "name": "East Coast Main Line"})
    assert is_active_railway({"railway": "light_rail", "name": "Metro"})
    assert not is_active_railway({"railway": "subway", "tunnel": "yes"})  # under the city centre
    assert not is_active_railway({"railway": "disused", "name": "Derwent Valley Railway"})
    assert not is_active_railway({"railway": "abandoned"})


def test_lines_keep_out_of_playgrounds_and_from_under_pylon_lines():
    from spotfinder import lines
    from spotfinder.rasterize import KEEP_OFF, PLAYGROUND_CODE, PYLON_CODE, VIADUCT_CODE

    assert VIADUCT_CODE not in KEEP_OFF  # you fly the arches
    land = np.zeros((40, 40), "uint8")
    land[5:15, 5:15] = PLAYGROUND_CODE
    land[:, 30:] = PYLON_CODE
    blocked = lines.keep_out(land, None, None, lines.FREESTYLE)
    assert blocked[5:15, 5:15].all() and blocked[:, 30:].all()
    assert blocked.sum() == 100 + 400


def test_power_lines_overhead_not_buried():
    from spotfinder.sources import osm

    assert osm.is_power_line({"power": "line"}) and osm.is_power_line({"power": "minor_line"})
    assert not osm.is_power_line({"power": "line", "location": "underground"})
    assert not osm.is_power_line({"power": "cable"}) and not osm.is_power_line({"power": "tower"})


def test_a_bridge_carrying_trains_is_not_one_to_fly_round():
    import geopandas as gpd
    from shapely.geometry import LineString

    from spotfinder.context import off_the_tracks

    tracks = gpd.GeoSeries([LineString([(0, 0), (1000, 0)])])  # the Durham Coast Line
    bridges = gpd.GeoSeries([
        LineString([(400, 0), (600, 0)]),      # Hawthorn Dene Viaduct: the railway runs along it
        LineString([(300, -60), (300, 60)]),   # a road bridge over the line
        LineString([(0, 500), (200, 500)]),    # a footbridge over a river nowhere near it
    ])
    kept = off_the_tracks(bridges, tracks)
    assert list(kept.index) == [1, 2]
    assert len(off_the_tracks(bridges, gpd.GeoSeries([], dtype="geometry"))) == 3


def test_what_the_take_off_stands_on(monkeypatch):
    import geopandas as gpd
    from shapely.geometry import box

    from spotfinder import export
    from spotfinder.sources import osm

    areas = gpd.GeoDataFrame({"tags": [
        {"leisure": "park", "name": "Derwent Walk Country Park"},
        {"landuse": "farmland"},                       # a grazed field inside the park
        {"natural": "beach", "name": "Longsands"},
        {"leisure": "park", "name": "Over 8 Play Area"},
    ]}, geometry=[box(0, 0, 1000, 1000), box(100, 100, 300, 300), box(2000, 0, 2200, 100), box(5000, 0, 5050, 50)])
    monkeypatch.setattr(osm, "extract", lambda region: {"areas": areas})
    g = export.Ground(None)
    assert g.at(500, 500) == ("public", "Derwent Walk Country Park")
    assert g.at(200, 200) == ("farm", None)
    assert g.at(2100, 50) == ("beach", "Longsands")
    assert g.at(5025, 25) == ("public", None)  # a name that only says what it is
    assert g.at(9000, 9000) == (None, None)
    pub = g.public(0, 1000, (1000, 1000))  # the same, on a 1 m grid for picking take-offs
    assert pub[500, 500] and not pub[800, 200] and pub.sum() == 1000 * 1000 - 200 * 200
    assert g.public(2000, 100, (100, 200)).all() and not g.public(9000, 9100, (50, 50)).any()


def test_viaduct_deck_gives_arches():
    from spotfinder import lines

    n = 120
    deck = np.zeros((n, n), bool)
    deck[58:63, 10:110] = True
    ohm = np.zeros((n, n), "float32")
    ohm[58:63, 10:110] = np.r_[np.linspace(2, 25, 50), np.linspace(25, 2, 50)]  # high over the middle
    a = lines.arches(deck, ohm)
    assert 4 <= len(a) <= 7 and all(h >= lines.ARCH_MIN_H for _, _, h in a)


def test_a_bridge_over_a_river_is_a_deck_in_the_3d_model(monkeypatch, tmp_path):
    import types

    import geopandas as gpd
    from PIL import Image
    from shapely.geometry import LineString, box

    from spotfinder import export
    from spotfinder.sources import osm

    lines_ = gpd.GeoDataFrame({"tags": [{"railway": "rail", "bridge": "yes"}, {"railway": "rail"},
                                        {"highway": "footway", "bridge": "yes"}, {"highway": "path", "bridge": "viaduct"}]},
                              geometry=[LineString([(160, 0), (160, 320)]), LineString([(60, 0), (60, 320)]),
                                        LineString([(100, 0), (100, 320)]), LineString([(220, 0), (220, 320)])])
    areas = gpd.GeoDataFrame({"tags": [{"man_made": "bridge"}, {"leisure": "park"}]},
                             geometry=[box(250, 140, 270, 180), box(0, 0, 50, 50)])
    monkeypatch.setattr(osm, "extract", lambda region: {"areas": areas, "lines": lines_})
    decks = export.Decks(None)
    m = decks.mask(0, 320, (320, 320))
    assert m[:, 157:163].all() and not m[:, 150].any()  # the railway on its bridge, 8 m wide...
    assert not m[:, 60].any() and m[150:170, 255].all() and not m[200:, :50].any()  # ...not on the ground
    assert not m[:, 100].any() and m[:, 220].all()  # a footbridge in a dene is the trees, a path's viaduct isn't
    # a river running east under it, with LiDAR seeing the bridge 20 m over the water
    n = 320
    water = np.zeros((n, n), bool)
    water[140:180, :] = True
    zero = np.zeros((n, n), "float32")
    over = np.where(water & m, 20.0, 0.0).astype("float32")
    over[140:180, 156:158] = 6  # its side, lower down
    t = Tile(x0=0, y1=n, ohm=zero, trees=zero, bldh=zero, bld=np.zeros((n, n), bool), water=water,
             ways=np.zeros((n, n), "uint8"), porosity=None, lidar=np.ones((n, n), bool), over_water=over)
    reader = types.SimpleNamespace(tile=lambda x0, y0, size, margin: t)
    region = types.SimpleNamespace(bbox=(0, 0, n, n))
    dtm, out = np.zeros((n // 5, n // 5), "float32"), tmp_path / "p.png"
    export.write_preview(reader, dtm, region, n / 2, n / 2, out, decks=decks)
    export._flush_pngs()  # (written in the background)
    px = np.asarray(Image.open(out).convert("RGB"))
    assert px[80, 80, 0] == 6 * 40 and px[80, 80, 1] == 20 * 4  # over the river: a deck 20 m up
    assert px[80, 78, 0] == 6 * 40 and px[80, 78, 1] == 20 * 4  # level across, not a block hanging off it
    assert px[80, 40, 0] == 40 and px[80, 40, 1] == 0  # the river beside it
    export.write_preview(reader, dtm, region, n / 2, n / 2, out)
    export._flush_pngs()
    assert tuple(np.asarray(Image.open(out).convert("RGB"))[80, 80, :2]) == (40, 0)  # it used to be missing


def test_run_weaves_through_neighbouring_arches():
    from spotfinder import lines

    ohm = np.zeros((200, 200), "float32")
    ohm[98:103, 10:190] = 20  # the deck is solid to LiDAR all the way along
    # seven arches 15 m apart, and one far end of the viaduct beyond a missing arch
    arch = [(100.0, 20.0 + 15 * k, 20.0) for k in range(7)] + [(100.0, 170.0, 20.0)]
    nodes = lines.nodes_from([], [], np.zeros((200, 200), bool), lines.FREESTYLE, arch=arch)
    nb = lines.links(nodes, ohm, lines.FREESTYLE)
    assert sorted(nb[3]) == [2, 4] and nb[7] == []
    score, path = lines.best_run(0, nodes, nb)
    assert path == list(range(lines.MAX_ARCHES))  # capped, so a long viaduct doesn't swamp every other line
    assert abs(score - lines.VALUE[lines.ARCH] * lines.MAX_ARCHES) < 1e-9
    ohm[85:92, 60:80] = 15  # trees crowding one side of the viaduct between the 4th and 5th arches
    nb = lines.links(nodes, ohm, lines.FREESTYLE)
    assert 4 not in nb[3] and sorted(nb[2]) == [1, 3]



def test_takeoff_leg_stays_off_homes():
    from spotfinder import lines

    ohm = np.zeros((200, 200), "float32")
    open_ = np.ones((200, 200), bool)
    blocked = np.zeros((200, 200), bool)
    blocked[60:80, :] = True  # a street of houses between the path (north) and the first gap
    tk = lines.takeoff(np.array([100.0, 100.0]), 6.0, ohm, open_, lines.FREESTYLE, blocked, hint=(40.0, 100.0))
    assert tk is not None and tk[0] > 80  # this side of the houses, not across them
    assert 6.0 + lines.TAKEOFF_MIN <= np.hypot(tk[0] - 100, tk[1] - 100) <= lines.TAKEOFF_MAX
    open_[80:94, :] = False  # a pond between the houses and the gap...
    ohm[107:200, 95:106] = 10  # ...and a wall behind it: the leg has to come in from the side
    tk = lines.takeoff(np.array([100.0, 100.0]), 6.0, ohm, open_, lines.FREESTYLE, blocked, hint=(40.0, 100.0))
    assert tk is not None and tk[0] >= 94 and not (tk[0] >= 105 and 93 <= tk[1] <= 107)


def test_take_off_on_public_ground_if_its_close():
    from spotfinder import lines

    flat, open_ = np.zeros((200, 200), "float32"), np.ones((200, 200), bool)
    first = np.array([100.0, 100.0])
    park = np.zeros((200, 200), bool)
    park[130:, :] = True  # a park starts 30 m south of the first move, with a farmer's field all round it
    tk = lines.takeoff(first, 6.0, flat, open_, lines.FREESTYLE, None)
    assert not park[tk]  # the nearest open ground is in the field
    tk = lines.takeoff(first, 6.0, flat, open_, lines.FREESTYLE, None, prefer=park)
    assert park[tk] and np.hypot(tk[0] - 100, tk[1] - 100) < 40
    park[:160] = False  # 60 m off: not worth the walk
    assert not park[lines.takeoff(first, 6.0, flat, open_, lines.FREESTYLE, None, prefer=park)]


def test_line_links_need_clear_air():
    from spotfinder import lines

    ohm = np.zeros((200, 200), "float32")
    nodes = np.array([[100, 50, lines.LONE, 1.0, 6], [100, 90, lines.GAP, 1.0, 6], [100, 130, lines.LONE, 1.0, 6]])
    nb = lines.links(nodes, ohm, lines.FREESTYLE)
    assert nb[0] == [1] and sorted(nb[1]) == [0, 2]
    ohm[80:120, 110] = 10  # a wall between the gap and the last tree
    nb = lines.links(nodes, ohm, lines.FREESTYLE)
    assert nb[1] == [0] and nb[2] == []


def test_lines_keep_off_school_grounds_right_up_to_the_hedge():
    from spotfinder import lines

    # The first few metres off a hedge are skipped for heights (that's the hedge), not for keep-off ground.
    blocked = np.zeros((60, 60), bool)
    blocked[37:39, 27:29] = True  # the corner of a school field, a few metres off the hedge
    nodes = np.array([[40, 30, lines.SKIM, 1.0, lines.END_SKIP], [30, 10, lines.SKIM, 1.0, 1.5],
                      [50, 10, lines.SKIM, 1.0, 1.5]])
    nb = lines.links(nodes, np.zeros((60, 60), "float32"), lines.WHOOP, blocked)
    assert nb[0] == [2]  # off the hedge the other way, not over the corner of the field
    # and the take-off leg in to the first move
    blocked = np.zeros((200, 200), bool)
    blocked[96:98, 90:111] = True  # the end of a school field just short of the hedge, on the path side
    tk = lines.takeoff(np.array([100.0, 100.0]), lines.END_SKIP, np.zeros((200, 200), "float32"),
                       np.ones((200, 200), bool), lines.FREESTYLE, blocked, hint=(40.0, 100.0))
    leg = np.rint(np.array(tk) + np.linspace(0, 1, 500)[:, None] * (np.array([100.0, 100.0]) - tk)).astype(int)
    assert not blocked[leg[:, 0], leg[:, 1]].any()


def test_a_link_bends_round_a_clump_of_trees():
    from spotfinder import lines

    ohm = np.zeros((200, 200), "float32")
    nodes = np.array([[100, 50, lines.LONE, 1.0, 6], [100, 100, lines.GAP, 1.0, 6]])
    ohm[95:106, 70:81] = 12  # a clump of trees right in the way
    assert lines.links(nodes, ohm, lines.FREESTYLE) == [[], []]  # no way straight through
    via = {}
    nb = lines.links(nodes, ohm, lines.FREESTYLE, via=via)
    assert nb == [[1], [0]] and (0, 1) in via
    r, c = via[(0, 1)]
    assert abs(c - 75) < 1 and abs(r - 100) >= 0.25 * 50 - 1  # off to one side of the clump
    straight = lines.path_length(nodes, [0, 1])
    assert straight == 50 and straight < lines.path_length(nodes, [0, 1], via) <= 1.3 * straight
    # the walk leaves along the first leg and arrives along the second
    nodes = np.vstack([nodes, [[100, 150, lines.GAP, 1.0, 6]]])
    via = {}
    nb = lines.links(nodes, ohm, lines.FREESTYLE, via=via)
    score, path = lines.best_run(0, nodes, nb, via)
    assert path == [0, 1, 2] and score < sum(lines.VALUE[int(k)] for k in nodes[:, 2]) * 1.15
    ohm[60:141, 70:81] = 12  # a whole wood: no bend gets round it
    via = {}
    assert lines.links(nodes[:2], ohm, lines.FREESTYLE, via=via) == [[], []] and not via


def test_run_prefers_variety_and_flow():
    from spotfinder import lines

    ohm = np.zeros((300, 300), "float32")
    # a straight run east: tree, gap, dive tree, gap; plus a skim node off at a hairpin angle
    nodes = np.array([[150, 30, lines.LONE, 1.0, 6], [150, 70, lines.GAP, 1.0, 6], [150, 110, lines.DIVE, 1.0, 6],
                      [150, 150, lines.GAP, 1.0, 6], [140, 60, lines.SKIM, 1.0, 6]])
    nb = lines.links(nodes, ohm, lines.FREESTYLE)
    score, path = lines.best_run(0, nodes, nb, width=1)  # the greedy walk
    assert path[:4] == [0, 1, 2, 3]
    # the beam may fit the skim in on the way (a 63 degree turn, so allowed) for the extra move type
    b_score, b_path = lines.best_run(0, nodes, nb)
    assert [i for i in b_path if i != 4][:4] == [0, 1, 2, 3] and b_score >= score
    assert score > sum(lines.VALUE[k] for k in (lines.LONE, lines.GAP, lines.DIVE, lines.GAP))


def test_analyse_reports_line_cells():
    n, m = 1080, 40
    ohm = np.zeros((n, n))
    for c in range(300, 700, 40):  # a row of separate trees across a field: orbit, gap, orbit...
        ohm[500:508, c:c + 8] = 12
    cells, _, _ = features.analyse(make_tile(ohm), margin=m, size=1000)
    assert cells["line5"].max() > 4 and cells["line5_n"].max() >= 5


def test_a_woods_edge_is_skimmed_from_the_field():
    from spotfinder import lines

    n, m = 1080, 40
    ohm = np.zeros((n, n))
    ohm[300:700, 200:500] = 12  # a wood in the middle of a field...
    ohm[490:500, 200:500] = 0  # ...with a 10 m ride through it
    _, _, _, runs = features.analyse(make_tile(ohm), margin=m, size=1000, want_lines=True)
    for name, lane in (("line5", lines.WOOD_EDGE), ("linew", lines.WALLS)):  # the whoop skims it closer in
        nodes = runs[name][0]
        on = nodes[(nodes[:, 2] == lines.SKIM) & (nodes[:, 4] == lane.r)]
        assert len(on) >= 20  # all round the wood, one every SKIM_STEP or so
        r, c = on[:, 0], on[:, 1]
        ride = (r >= 490) & (r < 500)
        off = np.maximum.reduce([300 - r, r - 699, 200 - c, c - 499])[~ride]  # metres out from the wood
        assert (off >= lane.near - 1).all() and (off <= lane.far + 1).all() and (on[:, 3] == 1.0).all()
        assert not (ride & (c >= 210) & (c < 490)).any()  # not along the ride, past its mouths: no room there
        # Skims no longer chain along a single edge (at most 1 skim per edge component, never two in a row).
        assert runs[name][1].max() > 0
        assert all(sum(nodes[j, 2] == lines.SKIM for j in p) <= lines.MAX_SKIMS for p in runs[name][2])


def test_the_whoop_skims_a_buildings_side_and_the_5_inch_keeps_off():
    from spotfinder import lines

    n, m = 1080, 40
    ohm = np.zeros((n, n))
    bld = np.zeros((n, n), dtype=bool)
    ohm[450:550, 300:700] = 15  # an office block on a big square
    bld[450:550, 300:700] = True
    ohm[600:604, 300:700] = 4  # with a low wall across the square: not tall enough to skim
    _, _, _, runs = features.analyse(make_tile(ohm, trees=np.zeros((n, n)), bld=bld), margin=m, size=1000,
                                     want_lines=True)
    nodes = runs["linew"][0]
    on = nodes[(nodes[:, 2] == lines.SKIM) & (nodes[:, 4] == lines.WALLS.r)]
    assert len(on) >= 30
    r, c = on[:, 0], on[:, 1]
    off = np.maximum.reduce([450 - r, r - 549, 300 - c, c - 699])
    assert (off >= lines.WALLS.near - 1).all() and (off <= lines.WALLS.far + 1).all()
    # One building is a single edge component: it gives skim candidates without chaining into a skim-only run.
    assert runs["linew"][1].max() > 0 and max(len(p) for p in runs["linew"][2]) == 1
    assert not (runs["line5"][0][:, 2] == lines.SKIM).any()  # 800 g keeps 12 m off buildings


def test_a_skim_says_what_its_along():
    from types import SimpleNamespace

    from spotfinder import export, lines

    ohm = np.zeros((100, 100), "float32")
    bld = np.zeros((100, 100), bool)
    ohm[20:40, 20:40], bld[20:40, 20:40] = 15, True  # an office block
    ohm[60:90, 20:40] = 12  # a wood
    t = SimpleNamespace(ohm=ohm, bld=bld)
    node = lambda r, c, kind, radius: np.array([r, c, kind, 1.0, radius], dtype=float)
    assert export.move_kind(t, node(30, 43, lines.SKIM, lines.WALLS.r), lines.WHOOP) == "wall"
    assert export.move_kind(t, node(75, 43, lines.SKIM, lines.WALLS.r), lines.WHOOP) == "edge"
    assert export.move_kind(t, node(75, 43, lines.SKIM, lines.END_SKIP), lines.WHOOP) == "skim"  # on a tree line
    assert export.move_kind(t, node(50, 50, lines.GAP, lines.END_SKIP), lines.WHOOP) == "gap"
    assert export._line_mix({"moves": [["gap"], ["wall"], ["edge"], ["skim"]]}) == "a gap, 3 skims"


def test_a_shot_orbits_the_lighthouse_round_its_open_side():
    from spotfinder import shots

    assert shots.longest_run(np.array([1, 1, 0, 0, 1, 1, 1], bool), circular=True) == (4, 5)
    assert shots.longest_run(np.array([1, 1, 0, 0, 1, 1, 1], bool)) == (4, 3)
    air = np.zeros((400, 400), "float32")
    air[195:205, 195:205] = 24  # a lighthouse 10 m across
    blocked = np.zeros((400, 400), bool)
    o = shots.orbit(air, blocked, (199.5, 199.5), 7.0, 24.0)
    assert o == {"r": 32, "h": 29, "alt": 29.0, "from": 0.0, "deg": 360.0}  # all the way round, 25 m out, 5 m over the top
    blocked[:, :170] = True  # the keepers' cottages and their gardens to the west
    o = shots.orbit(air, blocked, (199.5, 199.5), 7.0, 24.0)
    mid = (o["from"] + o["deg"] / 2) % 360
    assert o["r"] == 32 and 180 <= o["deg"] < 360 and abs(mid - 90) <= 6  # round the east side
    air[100:300, 220:300] = 26  # and a wood to the east taller than the orbit
    o = shots.orbit(air, blocked, (199.5, 199.5), 7.0, 24.0)
    assert o is None or abs((o["from"] + o["deg"] / 2) % 360 - 90) > 45
    assert shots.orbit(np.zeros((400, 400), "float32"), None, (200, 200), 80.0, 30.0) is None  # too big to orbit


def test_a_shot_passes_along_the_bridge_on_its_open_side():
    from spotfinder import shots

    air = np.zeros((400, 400), "float32")
    air[198:203, 50:350] = 25  # a viaduct's deck, 25 m up, running east
    blocked = np.zeros((400, 400), bool)
    blocked[:175, :] = True  # houses all along its north side
    p = shots.pass_along(air, blocked, [(200, 50), (200, 349)], 25.0)
    assert p["off"] == 25 and p["side"] == 180.0 and p["h"] == 25 and p["len"] >= 290  # south side, deck height
    assert abs(p["a"][0] - 225) < 1 and abs(p["b"][0] - 225) < 1
    blocked[:] = True
    assert shots.pass_along(air, blocked, [(200, 50), (200, 349)], 25.0) is None


def test_a_shot_flies_level_so_rising_ground_stays_under_it():
    from spotfinder import shots

    # a monument on the side of a hill that rises steeply to the west: no orbit round the uphill side
    air = np.zeros((400, 400), "float32")
    air[195:205, 195:205] = 24
    ground = np.broadcast_to(np.clip((185.0 - np.arange(400)) * 2, 0, None), (400, 400)).astype("float32")
    o = shots.orbit(air, None, (199.5, 199.5), 7.0, 24.0, ground)
    assert o["r"] == 32 and o["alt"] == 29.0 and 180 <= o["deg"] < 360
    assert abs((o["from"] + o["deg"] / 2) % 360 - 90) <= 6
    # a viaduct 30 m over a valley floor whose sides rise to it: the pass is the part over the valley
    ground = np.broadcast_to(np.clip((np.abs(np.arange(400) - 200.0) - 80) * 0.5, 0, None), (400, 400)).astype("float32")
    air = np.zeros((400, 400), "float32")
    air[198:203, 50:350] = np.clip(30 - ground[198:203, 50:350], 0, None)
    p = shots.pass_along(air, None, [(200, 50), (200, 349)], 30.0, ground)
    assert p["h"] == 30 and p["alt"] == 30.0 and 230 <= p["len"] <= 262
    assert 68 <= min(p["a"][1], p["b"][1]) and max(p["a"][1], p["b"][1]) <= 332
    flat = shots.pass_along(air, None, [(200, 50), (200, 349)], 30.0)
    assert flat["len"] > p["len"] + 30


def test_a_shot_flies_along_the_cliffs_out_over_the_bay():
    from spotfinder import shots

    # a bay 120 m across, with cliffs 30 m high round it: the pass follows them, level with the top, over the sea
    rr, cc = np.mgrid[:400, :400]
    sea = np.hypot(rr - 200, cc - 200) < 120
    ground = np.where(sea, 0.0, 30.0).astype("float32")
    q = np.radians(np.linspace(200, 340, 60))
    cliff = np.c_[200 - 120 * np.cos(q), 200 + 120 * np.sin(q)]  # round the west and north of the bay
    p = shots.pass_along(np.zeros((400, 400), "float32"), None, cliff, 30.0, ground)
    assert p["off"] == 25 and p["h"] == 30 and p["alt"] == 30.0 and p["len"] >= 200
    assert (np.hypot(p["path"][:, 0] - 200, p["path"][:, 1] - 200) < 100).all()  # out over the water
    assert len(p["look"]) == len(p["path"]) and (np.abs(np.hypot(p["look"][:, 0] - 200, p["look"][:, 1] - 200) - 120) < 1).all()


def test_lines_dont_fly_through_trees_hanging_over_a_river(monkeypatch):
    from spotfinder import lines

    seen = []
    links = lines.links
    monkeypatch.setattr(lines, "links", lambda nodes, ohm, *a, **k: seen.append(ohm) or links(nodes, ohm, *a, **k))
    n, m = 1080, 40
    t = make_tile(np.zeros((n, n)))
    t.water[480:530, :] = True  # a river, with trees hanging over its bank
    t.over_water = np.zeros((n, n), "float32")
    t.over_water[480:490, 300:400] = 9
    features.analyse(t, margin=m, size=1000)
    assert seen and all(o[485, 350] == 9 and o[520, 350] == 0 for o in seen)


def test_tree_in_a_loose_clump_is_not_an_orbit():
    n, m = 1080, 40
    ohm = np.zeros((n, n))
    ohm[600:606, 300:306] = 12
    ohm[600:606, 314:320] = 10  # a second tree 8 m away: the first passes its Voronoi ring, not an orbit
    _, _, lone = features.analyse(make_tile(ohm), margin=m, size=1000)
    assert len(lone) == 0
    ohm[600:606, 314:320] = 2  # just a low bush: still a fine orbit
    _, _, lone = features.analyse(make_tile(ohm), margin=m, size=1000)
    assert len(lone) == 1


def test_owner_of_picks_nearest_centre_of_boxes_holding_the_point():
    from spotfinder.export import owner_of

    regions = [
        {"key": "a", "bbox": [0, 0, 2, 2], "center": [1, 1]},
        {"key": "b", "bbox": [1.5, 0, 3.5, 2], "center": [2.5, 1]},
    ]
    assert owner_of(regions, 0.5, 1) == 0
    assert owner_of(regions, 1.9, 1) == 1  # in both boxes, nearer b's middle
    assert owner_of(regions, 3, 1) == 1
    assert owner_of(regions, 5, 1) is None


def test_3d_buildings_stay_listed_when_their_record_is_gone(tmp_path):
    from types import SimpleNamespace

    from spotfinder import buildings3d

    region = SimpleNamespace(out_dir=tmp_path / "out")
    tiles = tmp_path / "web" / "buildings"
    assert buildings3d.info(region, tiles) is None  # nothing built
    (tiles / "14" / "8100").mkdir(parents=True)
    (tiles / "14" / "8100" / "5200.pbf").write_bytes(b"x" * 10)
    assert buildings3d.info(region, tiles) == {"tiles": 1, "bytes": 10, "zoom": buildings3d.ZOOM}
    region.out_dir.mkdir()
    (region.out_dir / buildings3d.INFO).write_text('{"tiles": 731}')
    assert buildings3d.info(region, tiles) == {"tiles": 731}  # the real record wins


def test_owner_of_and_regions_index_use_bng_boxes_and_hand_priority(monkeypatch, tmp_path):
    from spotfinder import config, export

    # Explicit bbox_bng + hand matches seams.owner (hand beats grid even nearer grid's centre).
    shef = {"key": "sheffield", "bbox": [-1.77677, 53.22421, -1.1707, 53.58637], "center": [-1.475, 53.40566],
            "bbox_bng": [415000, 370000, 455000, 410000], "hand": True}
    grid = {"key": "gse20", "bbox": [-1.92633, 53.35997, -1.31957, 53.72138], "center": [-1.62423, 53.54105],
            "bbox_bng": [405000, 385000, 445000, 425000], "hand": False}
    assert export.owner_of([grid, shef], -1.7000, 53.5680) == 1  # inside both: hand beats grid
    assert export.owner_of([shef, grid], -1.7755, 53.5685) == 1  # outside Sheffield's BNG box, inside its lon/lat bbox
    assert export.owner_of([shef], -1.7755, 53.5685) is None     # outside the only BNG box -> None

    # write_regions_index writes bbox_bng and hand to regions.json
    hand_reg = config.Region("sheffield", "Sheffield", (415000, 370000, 455000, 410000))
    grid_reg = config.Region("gse20", "Grid SE20", (405000, 385000, 445000, 425000))
    monkeypatch.setattr(config, "CONFIG_DIR", tmp_path / "cfg")
    monkeypatch.setattr(export, "WEB_DATA_DIR", tmp_path / "web")
    monkeypatch.setattr(config, "load_regions", lambda grid=True: {"sheffield": hand_reg, "gse20": grid_reg} if grid else {"sheffield": hand_reg})
    for k in ("sheffield", "gse20"):
        (tmp_path / "web" / k).mkdir(parents=True)
        (tmp_path / "web" / k / "meta.json").write_text('{"profiles":{}}')
    out = export.write_regions_index()
    by_key = {r["key"]: r for r in out}
    assert by_key["sheffield"]["bbox_bng"] == [415000, 370000, 455000, 410000] and by_key["sheffield"]["hand"] is True
    assert by_key["gse20"]["bbox_bng"] == [405000, 385000, 445000, 425000] and by_key["gse20"]["hand"] is False
    saved = json.loads((tmp_path / "web" / "regions.json").read_text())
    assert saved == out


def _comps(p, v=0.0, **kw):
    out = {k: np.array(v) for k in p.weights}
    out.update(hazard_core=np.array(0.0), road_core=np.array(0.0))
    out.update({k: np.array(x) for k, x in kw.items()})
    return out


def test_one_great_subject_beats_several_middling_ones():
    p = scoring.PROFILES["freestyle5"]
    base = dict(flow=0.5, space=0.5, public=0.5)
    great_bando = scoring.rule_score(_comps(p, **base, bando=1.0), p)
    bits = scoring.rule_score(_comps(p, **base, bando=0.5, bridge=0.5, beach=0.5), p)
    assert great_bando > bits
    # ...and a second subject on top of a perfect one adds less than the first did
    plain = float(scoring.rule_score(_comps(p, **base), p))
    both = float(scoring.rule_score(_comps(p, **base, bando=1.0, bridge=1.0), p))
    assert both - float(great_bando) < 0.5 * (float(great_bando) - plain)
    # cine5: the Angel is a hero and a landmark, one icon: the second label adds less than the first
    c5 = scoring.PROFILES["cine5"]
    one = float(scoring.rule_score(_comps(c5, landmark=1.0), c5))
    angel = float(scoring.rule_score(_comps(c5, hero=1.0, landmark=1.0), c5))
    assert one < angel < 2 * one


def test_power_line_through_the_middle_caps_the_score():
    p = scoring.PROFILES["freestyle5"]
    good = dict(flow=0.8, space=0.8, public=0.8, relief=0.8, bando=1.0)
    clean = float(scoring.rule_score(_comps(p, **good), p))
    middle = float(scoring.rule_score(_comps(p, **good, hazard=0.5, hazard_core=1.0), p))
    corner = float(scoring.rule_score(_comps(p, **good, hazard=0.15), p))
    assert middle <= 0.45 * clean
    assert 0.9 * clean < corner < clean
    # why() books the cap against hazard, and the parts still add up to the score
    parts = scoring.rule_parts(_comps(p, **good, hazard=0.5, hazard_core=1.0), p)
    assert min(parts, key=lambda k: parts[k]) == "hazard"
    assert abs(sum(float(v) for v in parts.values()) / scoring.rule_total(p) - middle) < 1e-9


def test_the_line_and_its_obstacles_are_not_counted_twice():
    p = scoring.PROFILES["freestyle5"]
    gain = lambda flow: float(scoring.rule_score(_comps(p, flow=flow, gaps=1.0, lone=1.0, edges=1.0), p)
                              - scoring.rule_score(_comps(p, flow=flow), p))
    # gaps, orbits and skims add less once the line already flies through them
    assert gain(1.0) < 0.65 * gain(0.0)


def test_busy_counts_cafes_not_offices():
    from spotfinder import context

    assert context.place_weight("cafe") == 1.0 and context.place_weight("fashion_and_apparel_store") == 1.0
    assert context.place_weight("home_service") < 0.5 and context.place_weight("storage_facility") < 0.5
    assert context.place_weight("cafe", 0.2) < context.place_weight("cafe", 0.9)

def test_beam_run_beats_greedy_dead_end():
    from spotfinder import lines

    # From a gap the greedy walk takes the best next move, an arch-sized dive tree, which is a dead end. The
    # weaker orbit next to it leads on to a chain of gaps and dives: the beam keeps that line going.
    G, L, D = lines.GAP, lines.LONE, lines.DIVE
    nodes = np.array([[100, 100, G, 1.0, 6],   # 0 start
                      [100, 130, D, 1.0, 6],   # 1 the tempting dead end
                      [130, 100, L, 0.5, 6],   # 2 a weak orbit...
                      [160, 100, G, 1.0, 6],   # 3 ...then a chain of good moves straight on
                      [190, 100, D, 1.0, 6],
                      [220, 100, G, 1.0, 6]], dtype="float64")
    nb = [[1, 2], [0], [0, 3], [2, 4], [3, 5], [4]]
    g_score, g_path = lines.greedy_run(0, nodes, nb)
    assert g_path == [0, 1]
    b_score, b_path = lines.beam_run(0, nodes, nb)
    assert b_path == [0, 2, 3, 4, 5] and b_score > g_score
    score, path = lines.best_run(0, nodes, nb)
    assert (score, path) == (b_score, b_path)
    # width 1 is the greedy walk, and best_run never scores below it on random graphs
    assert lines.best_run(0, nodes, nb, width=1) == (g_score, g_path)
    rng = np.random.default_rng(3)
    for _ in range(20):
        n = 25
        pts = rng.uniform(0, 200, (n, 2))
        nd = np.column_stack([pts, rng.integers(0, 5, n), rng.uniform(0.2, 1, n), np.full(n, 6.0)])
        nb = lines.links(nd, np.zeros((220, 220), "float32"), lines.FREESTYLE)
        s_g, _ = lines.all_runs(nd, nb, width=1)
        s_b, paths = lines.all_runs(nd, nb)
        assert (s_b >= s_g - 1e-9).all()
        assert all(len(p) <= lines.MAX_NODES and len(set(p)) == len(p) for p in paths)
        assert all(sum(nd[i, 2] == lines.ARCH for i in p) <= lines.MAX_ARCHES for p in paths)


def test_lidar_confidence_shrinks_canopy_detail():
    from spotfinder import scoring

    p = scoring.PROFILES["freestyle5"]
    H, W = 40, 40
    lid = np.zeros((H, W))
    lid[:, :20] = 1.0  # LiDAR on the west half only
    gaps = np.zeros((H, W))
    gaps[::4, ::4] = 1.0  # the same pattern of gaps everywhere
    c = {"gaps": gaps.copy(), "space": gaps.copy()}
    out = scoring.lidar_confidence(c, {"lidar_frac": lid}, p)
    assert out["space"] is c["space"]  # not an obstacle-detail component
    west, east = (slice(None), slice(0, 16)), (slice(None), slice(24, 40))
    assert np.allclose(out["gaps"][west], gaps[west])  # trusted in full under LiDAR
    e = out["gaps"][east]
    assert np.isclose(e.max() - e.min(), scoring.CANOPY_TRUST)  # half the spread kept
    assert e.max() < 1 and e.min() > 0  # pulled in from both ends, towards a neutral in between
    w = 1 - np.clip(scoring.win_mean(lid, p.radius_cells) / scoring.LIDAR_FULL, 0, 1)
    canopy = w == 1
    assert abs(out["gaps"][canopy].mean() - gaps[canopy].mean()) < 0.01  # canopy places neither gain nor lose on average
    # a region with no LiDAR at all has nothing to compare: as it was
    assert scoring.lidar_confidence(c, {"lidar_frac": np.zeros((H, W))}, p) is c


def _tmp_region(monkeypatch, tmp_path, key="t", bbox=(0, 0, 3000, 3000)):
    from spotfinder import config

    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    return config.Region(key=key, name=key, bbox=bbox)


def test_built_plus_top_selects_both_sets_of_squares(monkeypatch, tmp_path):
    from spotfinder.sources import lidar_wcs

    region = _tmp_region(monkeypatch, tmp_path)
    monkeypatch.setattr(lidar_wcs, "built_tiles", lambda r: [(0, 2000), (1000, 2000)])
    monkeypatch.setattr(lidar_wcs, "spot_tiles", lambda r, top: [(1000, 2000), (2000, 0)][:top])
    tiles, what = lidar_wcs.select_tiles(region, top=2, built=True)
    assert tiles == [(0, 2000), (1000, 2000), (2000, 0)] and what == "built-up squares + top 2 spots"
    assert lidar_wcs.select_tiles(region, built=True)[0] == [(0, 2000), (1000, 2000)]
    assert lidar_wcs.select_tiles(region, top=1)[0] == [(1000, 2000)]
    assert len(lidar_wcs.select_tiles(region)[0]) == 9  # whole region

    # The top-up fetches only the squares under the spots that aren't cached yet, without the network.
    fetched = []

    def fake_fetch(session, reg, x, y):
        fetched.append((x, y))
        np.savez_compressed(lidar_wcs.tiles_dir(reg) / f"{x}_{y}.npz", empty=np.array(1)) if x == 2000 and y == 1000 \
            else np.savez_compressed(lidar_wcs.tiles_dir(reg) / f"{x}_{y}.npz", ndsm=np.zeros(1))
        return "empty" if (x, y) == (2000, 1000) else "ok"

    stitched = []
    monkeypatch.setattr(lidar_wcs, "fetch_tile", fake_fetch)
    monkeypatch.setattr(lidar_wcs, "assemble", lambda reg: stitched.append(reg.key))
    for x, y in [(0, 2000), (1000, 2000)]:  # the first pass's built-up squares
        np.savez_compressed(lidar_wcs.tiles_dir(region) / f"{x}_{y}.npz", ndsm=np.zeros(1))
    monkeypatch.setattr(lidar_wcs, "spot_tiles", lambda r, top: [(1000, 2000), (2000, 0), (2000, 1000)])
    got = lidar_wcs.top_up(region, 50)
    assert sorted(fetched) == [(2000, 0), (2000, 1000)] and got == [(2000, 0)] and stitched == ["t"]
    fetched.clear()
    assert lidar_wcs.top_up(region, 50) == [] and fetched == [] and stitched == ["t"]  # all cached now

    # ...and the queue's second pass recomputes and rescores only when something new came in.
    from spotfinder import queue

    calls = []
    monkeypatch.setattr(queue.lidar_wcs, "top_up", lambda r, top, workers: [(2000, 0)] if top else [])
    monkeypatch.setattr(queue.pipeline, "update_height_tiles", lambda r, t, workers: calls.append(("cells", t)))
    monkeypatch.setattr(queue.pipeline, "score_and_export", lambda r: calls.append(("score",)))
    assert queue.top_up_pass(region, 50) == 1 and calls == [("cells", [(2000, 0)]), ("score",)]
    calls.clear()
    assert queue.top_up_pass(region, 0) == 0 and calls == []


def test_update_height_tiles_patches_just_those_squares(monkeypatch, tmp_path):
    import pandas as pd

    from spotfinder import features, pipeline

    region = _tmp_region(monkeypatch, tmp_path, bbox=(0, 0, 2000, 2000))
    old = {k: np.full((40, 40), 1.0, "float32") for k in features.CELL_FEATURES}
    old["dist_path"] = np.full((40, 40), 7.0, "float32")
    np.savez_compressed(region.out_dir / "cells.npz", **old)
    pd.DataFrame({"x": [500.0, 1500.0], "y": [1500.0, 500.0], "width_m": [4.0, 4.0]}).to_parquet(region.out_dir / "gaps.parquet")
    pd.DataFrame({"x": [1500.0], "y": [500.0], "height_m": [9.0]}).to_parquet(region.out_dir / "lone.parquet")

    def fake_run(reg, workers, use_lidar, only):
        assert only == {(1000, 0)}
        new = {k: np.zeros((40, 40), "float32") for k in features.CELL_FEATURES}
        for k in new:
            new[k][20:, 20:] = 2.0  # the south-east square
        gaps = pd.DataFrame({"x": [1600.0], "y": [400.0], "width_m": [5.0]})
        return new, gaps, pd.DataFrame({"x": [], "y": [], "height_m": []})

    monkeypatch.setattr(pipeline.features, "run", fake_run)
    monkeypatch.setattr(pipeline.context, "context_features", lambda r: {"dist_path": np.full((40, 40), 3.0, "float32")})
    monkeypatch.setattr(pipeline.context, "load_dtm", lambda r: (np.zeros((400, 400), "float32"), "test"))
    monkeypatch.setattr(pipeline.context, "terrain_features", lambda d: {})
    cells = pipeline.update_height_tiles(region, [(1000, 0)])
    assert (cells["gaps"][20:, 20:] == 2).all() and (cells["gaps"][:20] == 1).all() and (cells["gaps"][:, :20] == 1).all()
    assert (cells["dist_path"] == 3).all()
    g = pd.read_parquet(region.out_dir / "gaps.parquet")
    assert sorted(g["x"]) == [500.0, 1600.0]  # the old gap in that square went, the new one came in
    assert len(pd.read_parquet(region.out_dir / "lone.parquet")) == 0
    assert (pipeline.load_cells(region)["gaps"][20:, 20:] == 2).all()


CTX_KEYS = ["dist_water", "dist_bridge", "dist_bridge_fly", "dist_footbridge", "dist_bando", "dist_beach", "dist_sea",
            "dist_cliff", "dist_quarry", "dist_landmark", "dist_icon", "dist_hero", "dist_hazard", "dist_parking",
            "dist_path", "dist_road_minor", "dist_road_busy", "public_frac", "farm_frac", "beach_frac", "inst_frac",
            "places_n", "bld_n", "a3_frac", "a1_frac", "flags", "dist_a3_edge", "elev", "relief_250", "slope_p90",
            "steep_frac", "tpi_600"]


def _world(H, W, seed=0):
    """A made-up stretch of country on the 50 m grid: every cells.npz feature, with gaps, lone trees, runs
    and woods scattered about."""
    from spotfinder import features

    rng = np.random.default_rng(seed)
    w = {k: np.zeros((H, W), "float32") for k in features.CELL_FEATURES + CTX_KEYS}
    for k in ("gaps", "lone", "treeline_m", "edge_tree_m", "edge_w_m", "line5", "linew", "places_n"):
        w[k] = (rng.random((H, W)) < 0.08).astype("float32") * rng.uniform(1, 20, (H, W)).astype("float32")
    w["lone_h_max"] = np.where(w["lone"] > 0, 10, 0).astype("float32")
    w["open_frac"] = rng.uniform(0.3, 1, (H, W)).astype("float32")
    w["tall_frac"] = (1 - w["open_frac"]) * 0.8
    w["tree_frac"], w["h_p90"], w["tree_h_p90"] = w["tall_frac"], w["tall_frac"] * 25, w["tall_frac"] * 20
    w["elev"] = (np.add.outer(np.arange(H), np.arange(W)) * 0.4).astype("float32")
    w["relief_250"] = rng.uniform(0, 30, (H, W)).astype("float32")
    for k in [k for k in CTX_KEYS if k.startswith("dist_")]:
        w[k] = rng.uniform(0, 800, (H, W)).astype("float32")
    w["a3_frac"] = w["a1_frac"] = np.ones((H, W), "float32")
    w["lidar_frac"] = np.ones((H, W), "float32")
    return w


def test_seam_scores_near_the_edge_like_the_middle(monkeypatch, tmp_path):
    """Two abutting regions cut from one world: with the neighbour's cells as a halo, every component of a
    cell next to the seam comes out exactly as it does scoring the whole world in one go."""
    from spotfinder import config, derived, pipeline, scoring, seams

    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    H, W = 140, 120
    world = _world(H, W)
    a = config.Region("a", "a", (0, 0, 3000, 7000))      # west half: columns 0..59
    b = config.Region("b", "b", (3000, 0, 6000, 7000))   # east half
    regions = {"a": a, "b": b}
    monkeypatch.setattr(seams, "load_regions", lambda grid=True: regions if grid else {})
    np.savez_compressed(b.out_dir / "cells.npz", **{k: v[:, 60:] for k, v in world.items()})
    np.savez_compressed(a.out_dir / "cells.npz", **{k: v[:, :60] for k, v in world.items()})
    whole = derived.add_derived(world, config.Region("w", "w", (0, 0, 6000, 7000)))

    import pandas as pd

    pd.DataFrame({"x": [3025.0], "y": [3525.0], "width_m": [5.0], "flank_h_m": [15.0], "through": [True]}).to_parquet(
        b.out_dir / "gaps.parquet")  # a gap just over the seam, in b's first column
    cells_h, core = pipeline.scoring_cells(a)
    assert cells_h["gaps"].shape == (H + 2 * seams.HALO, 60 + 2 * seams.HALO)
    assert cells_h["gq5"][69 + seams.HALO, 60 + seams.HALO] == 1.0 and cells_h["gq5"].sum() == 1.0
    whole["gq5"][69, 60] = whole["gqw"][69, 60] = 1.0  # the same gap, scoring the whole world
    for p in scoring.PROFILES.values():
        got = seams.crop(scoring.components(cells_h, p, legal_only=False), core)
        ref = scoring.components(whole, p, legal_only=False)
        mid = (slice(45, 95), slice(45, 60))  # the 2 km look-around from here stays inside the world
        for k in got:
            assert np.allclose(got[k][mid], ref[k][mid]), (p.key, k)
        # without the halo the cells by the seam come out differently (lower, for the window sums)
        cut = derived.add_derived({k: v[:, :60] for k, v in world.items()}, a)
        naive = scoring.components(cut, p, legal_only=False)
        if p.key == "freestyle5":
            assert (naive["lone"][45:95, 58:60] < ref["lone"][45:95, 58:60] - 1e-9).any()
            assert (naive["lone"][45:95, 58:60] <= ref["lone"][45:95, 58:60] + 1e-9).all()
    # the sunset skyline sees over the seam too
    assert np.allclose(seams.crop(cells_h, core)["sunset_horizon"][45:95, 45:], whole["sunset_horizon"][45:95, 45:60])

    # No neighbour computed: the edge is mirrored, not left empty
    (b.out_dir / "cells.npz").unlink()
    cells_h, core = pipeline.scoring_cells(a)
    edge = cells_h["gaps"][core[0], 60 + seams.HALO:60 + seams.HALO + 3]  # first cells past the east edge
    assert np.array_equal(edge, world["gaps"][:, 59:56:-1])


def test_overlapping_regions_each_place_listed_once(monkeypatch, tmp_path):
    from spotfinder import config, export, seams

    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    hand = config.Region("hand", "hand", (0, 0, 4000, 4000))
    g1 = config.Region("gx", "gx", (2000, 0, 6000, 4000))  # a grid box overlapping the hand one by 2 km
    g2 = config.Region("gy", "gy", (6000, 0, 10000, 4000))  # and the next grid box along, abutting
    regions = {"hand": hand, "gx": g1, "gy": g2}
    for r in regions.values():
        np.savez_compressed(r.out_dir / "cells.npz", gaps=np.zeros((80, 80), "float32"))
    mine = {k: seams.owned(r, (80, 80), regions, {"hand"}) for k, r in regions.items()}
    assert mine["hand"].all()  # the hand-made region keeps its whole box
    assert not mine["gx"][:, :40].any() and mine["gx"][:, 40:].all()  # the grid box loses the overlap
    assert mine["gy"].all()
    # every cell centre in the three boxes is owned exactly once
    xs = np.arange(25, 10000, 50)
    count = np.zeros(len(xs), int)
    for k, r in regions.items():
        c = ((xs - r.bbox[0]) // 50).astype(int)
        inside = (xs >= r.bbox[0]) & (xs < r.bbox[2])
        count[inside] += mine[k][40, c[inside]]
    assert (count == 1).all()
    # an uncomputed hand region doesn't take ground away
    (hand.out_dir / "cells.npz").unlink()
    assert seams.owned(g1, (80, 80), regions, {"hand"}).all()
    # the national map uses the same rule
    assert seams.owner(2500, 100, list(regions.values()), regions, {"hand"}).key == "hand"
    assert seams.owner(6500, 100, list(regions.values()), regions, {"hand"}).key == "gy"
    two_hand = {"hand": hand, "h2": config.Region("h2", "h2", (3000, 0, 7000, 4000))}
    assert seams.owner(3400, 100, list(two_hand.values()), two_hand, {"hand", "h2"}).key == "hand"  # nearer centre
    assert seams.owner(3600, 100, list(two_hand.values()), two_hand, {"hand", "h2"}).key == "h2"


def test_tile_margin_reads_over_the_seam(monkeypatch, tmp_path):
    import rasterio
    from rasterio.transform import from_origin

    from spotfinder import config, heights

    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    a = config.Region("a", "a", (0, 0, 1000, 1000))
    b = config.Region("b", "b", (1000, 0, 2000, 1000))
    c = config.Region("c", "c", (0, 1000, 1000, 2000))  # to the north, never prepared here
    monkeypatch.setattr(config, "load_regions", lambda grid=True: {"a": a, "b": b, "c": c})
    for r, val in ((a, 3), (b, 7)):
        for name in ("chm_1m.tif", "bld_dm_1m.tif", "water_1m.tif", "ways_1m.tif"):
            with rasterio.open(r.cache_dir / name, "w", driver="GTiff", width=1000, height=1000, count=1, dtype="uint8",
                               crs=config.BNG, transform=from_origin(r.bbox[0], r.bbox[3], 1, 1)) as dst:
                dst.write(np.full((1000, 1000), val if name == "chm_1m.tif" else 0, "uint8"), 1)
    t = heights.HeightReader(a, use_lidar=False).tile(0, 0, 1000, 40)
    assert t.ohm.shape == (1080, 1080)
    assert (t.ohm[40:1040, 40:1040] == 3).all()       # a's own ground
    assert (t.ohm[40:1040, 1040:] == 7).all()          # the margin over the seam is b's trees, not empty
    assert (t.ohm[:40, :] == 0).all() and (t.ohm[:, :40] == 0).all()  # nothing computed north or west
    assert not (tmp_path / "cache" / "c").exists()
