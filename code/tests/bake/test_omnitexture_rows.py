"""Omni-Texture's sheets (launchers/omnitexture_rows.py): several views' outlines laid out in one square picture at
one scale, in rows, by their outlines and not their boxes, a gap apart.

    code\\venvs\\imesh\\Scripts\\python code/tests/in_tool_venv.py code/tests/bake/test_omnitexture_rows.py
"""

from __future__ import annotations

from itertools import combinations

import numpy as np

import omnitexture_rows as r
from test_omnitexture_pack import apart, box, drawn, figure, t_pose

SIDE = 1024
BETWEEN, EDGE = 12, 8        # px of the outlines: between two views, and to the picture's edge


def laid(outlines: list[np.ndarray]) -> r.Layout:
    return r.Rows(outlines, BETWEEN, EDGE).pack(list(range(len(outlines))))


def block(width: int, height: int) -> np.ndarray:
    return np.ones((height, width), dtype=bool)


def reading_order(layout: r.Layout) -> list[int]:
    """The views row by row from the top, each row from the left (rows: tops within a tenth of the picture)."""
    return sorted(range(len(layout.places)), key=lambda k: (round(layout.places[k][1] * 10), layout.places[k][0]))


def in_picture(layout: r.Layout, length: float) -> float:
    """Pixels of the outlines as pixels of a SIDE picture."""
    return length * layout.scale * SIDE


def assert_apart(outlines: list[np.ndarray], layout: r.Layout) -> None:
    """Every two views BETWEEN apart, every view EDGE from the picture's edge (to the pixel the drawing rounds by)."""
    pictures = drawn(outlines, layout)
    for a, b in combinations(pictures, 2):
        assert apart(a, b, int(in_picture(layout, BETWEEN)) - 1)
    for picture in pictures:
        x0, y0, x1, y1 = box(picture)
        assert min(x0, y0, SIDE - x1, SIDE - y1) >= int(in_picture(layout, EDGE)) - 1


def test_one_view_fills_the_picture_but_the_edge_and_lies_in_its_middle() -> None:
    outline = figure(150, 360)
    layout = laid([outline])
    assert layout.scale == 1.0 / (360 + 2 * EDGE)
    x0, y0, x1, y1 = box(drawn([outline], layout)[0])
    assert abs(y0 - in_picture(layout, EDGE)) <= 1 and abs(SIDE - y1 - in_picture(layout, EDGE)) <= 1
    assert abs(x0 - (SIDE - x1)) <= 1


def test_two_figures_stand_side_by_side_as_large_as_one_with_the_room_left_shared_out() -> None:
    outlines = [figure(), figure()]
    layout = laid(outlines)
    assert layout.scale == 1.0 / (360 + 2 * EDGE), "their height bounds them, as it does one alone"
    (ax0, ay0, ax1, _), (bx0, by0, bx1, _) = (box(picture) for picture in drawn(outlines, layout))
    assert ay0 == by0 and ax1 < bx0
    left, between, right = ax0, bx0 - ax1, SIDE - bx1
    assert abs(left - right) <= 1
    assert between > in_picture(layout, BETWEEN) + 8, "more than the gap: the row's spare room"
    assert left > in_picture(layout, EDGE) + 8


def test_the_views_keep_the_gap_from_each_other_and_from_the_edge() -> None:
    outlines = [figure(), figure(120, 300), t_pose(), figure(200, 330), t_pose(240, 300), figure(90, 384)]
    assert_apart(outlines, laid(outlines))


def test_figures_with_their_arms_out_stand_with_one_arm_above_the_others() -> None:
    outlines = [t_pose(), t_pose()]
    layout = laid(outlines)
    by_their_boxes = 1.0 / (2 * 300 + BETWEEN + 2 * EDGE)
    assert layout.scale > 1.15 * by_their_boxes
    assert_apart(outlines, layout)


def test_two_shapes_that_fit_corner_to_corner_lie_so() -> None:
    """Neither side by side nor one above the other: two triangles, each lifted along the other's slope."""
    outlines = [np.tri(300, dtype=bool), np.tri(300, dtype=bool)]
    layout = laid(outlines)
    assert layout.scale > 1.25 / (2 * 300 + BETWEEN + 2 * EDGE)
    assert_apart(outlines, layout)


def test_the_views_are_shared_out_among_the_rows_that_leave_them_largest() -> None:
    """Two wide ones and four narrow ones: in their order - the wide two in a row, then the others in two rows -
    they need 812 px; a wide one with a narrow one, twice, and the last two under them need 624."""
    outlines = [block(400, 200), block(400, 200), *[block(190, 200)] * 4]
    layout = laid(outlines)
    assert layout.scale == 1.0 / (3 * 200 + 2 * BETWEEN + 2 * EDGE)
    assert_apart(outlines, layout)


def test_a_rows_views_stand_in_their_own_order_where_that_costs_nothing() -> None:
    """Six views of two heights' worth of room: the front with the two it shares a row with, then the back with
    its two. The front (a thick foot, a thin body to the right) and the third view (a thick head, a thin body to
    the left) are narrowest with the third first, hooked into each other - but the rows' height bounds the
    picture, not their width, so they stand as the views come."""
    front = block(293, 384)
    front[:200, :143] = False
    third = block(198, 384)
    third[170:, 100:] = False
    outlines = [front, block(293, 384), third, block(247, 384), block(247, 384), block(198, 384)]
    rows = r.Rows(outlines, BETWEEN, EDGE)
    assert rows._row((2, 0)).width < rows._row((0, 2)).width - 50
    layout = rows.pack(list(range(6)))
    assert layout.scale == 1.0 / (2 * 384 + BETWEEN + 2 * EDGE)
    assert reading_order(layout) == [0, 2, 3, 1, 4, 5]
    assert_apart(outlines, layout)


def test_whether_views_can_share_a_picture_is_one_quick_question_that_the_layout_bears_out() -> None:
    outlines = [figure(), figure(120, 300), t_pose(), figure(200, 330), t_pose(240, 300), figure(90, 384)]
    rows = r.Rows(outlines, BETWEEN, EDGE)
    for count in (2, 3, 4, 6):
        for views in list(combinations(range(6), count))[:6]:
            reached = rows.pack(list(views)).scale
            quick = max(scale for scale in (reached * share for share in (0.6, 0.8, 0.9, 1.0, 1.1))
                        if rows.fits(list(views), scale))
            assert reached * 0.6 <= quick <= reached, "never more than the layout reaches"
    assert not rows.fits([0, 1, 2, 3, 4, 5], 1.0 / 384), "six views are not each as large as one alone"


def test_a_layout_does_not_depend_on_what_was_asked_before() -> None:
    outlines = [figure(), figure(120, 300), t_pose(), figure(200, 330), t_pose(240, 300), figure(90, 384)]
    asked = r.Rows(outlines, BETWEEN, EDGE)
    for views in ([0, 1], [2, 4], [0, 1, 2, 3, 4, 5], [1, 3, 5]):
        assert asked.fits(views, 1.0 / 500) in (True, False)
        assert asked.pack(views) == r.Rows(outlines, BETWEEN, EDGE).pack(views)
