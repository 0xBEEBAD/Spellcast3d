"""Several views of one model laid out in one square picture, in rows, for Omni-Texture's worker.

Qwen-Image paints every view of a sheet in one picture, so the views agree in colour, and the larger the model is in
that picture the more of it there is to place the painting by. So the views are laid out by their outlines, not by
their boxes, and as close as they may come: a gap stays between two of them, or Qwen-Image draws them as one object.
They keep one scale - the model is as large in each - and are never turned or mirrored (a mirrored view is painted
as it is read: writing on it would lie backwards on the model).

The views stand in rows. A row's figures are pushed together from the left until the gap lies between their
outlines, the rows pushed together from the top the same way: one figure's arm may reach over another's, a head
rise between two feet. Rows.pack() tries every way to share the views out among rows, each row in its narrowest
order; the few ways that need the smallest squares are then worked out - their rows in every order, each figure
lifted and each row slid wherever that makes the square smaller. Lengths are pixels of the outlines; a Layout's are
sides of the picture, so one layout serves a picture of any size.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from itertools import combinations, islice, permutations

import numpy as np

NONE = 1 << 20               # in a profile: the shape has nothing on that line (where it starts; -NONE: where it ends)
KEPT = 6                     # the ways to share the views out among rows that are worked out
ORDERS = 24                  # the orders such a way's rows are tried in, at the most
NESTED = 0.25                # of the rows' heights: what pushing them together is taken to save at the most
HALVINGS = 5                 # a lift or a slide is tried in steps from half its room down to this many halvings of it


@dataclass(frozen=True)
class Layout:
    """Where the views lie in a square picture, in sides of it: `scale` (per outline pixel) and per view the place
    of its outline's top left corner, (x, y)."""
    scale: float
    places: list[tuple[float, float]]


@dataclass(frozen=True)
class _Profile:
    """A shape as what is pushed against it meets it: per line across the push, where the shape starts and where
    it ends (one past its last pixel)."""
    start: np.ndarray
    end: np.ndarray


def _profile(mask: np.ndarray) -> _Profile:
    """A mask's profile along its rows."""
    filled = mask.any(axis=1)
    start = np.where(filled, mask.argmax(axis=1), NONE)
    end = np.where(filled, mask.shape[1] - mask[:, ::-1].argmax(axis=1), -NONE)
    return _Profile(start.astype(np.int64), end.astype(np.int64))


def _pushed(shapes: list[_Profile], shifts: list[int], gap: int) -> tuple[list[int], int]:
    """The shapes one after another along the push, shape i `shifts[i]` lines across it, each moved back to the
    start or until `gap` px lie between it and those before it - on its own lines and on those within `gap` of
    them -> where each begins, and where the last of them ends."""
    reach = np.full(max(shift + len(shape.start) for shape, shift in zip(shapes, shifts)), -NONE, dtype=np.int64)
    begins = []
    for shape, shift in zip(shapes, shifts):
        lines = slice(shift, shift + len(shape.start))
        near = np.lib.stride_tricks.sliding_window_view(np.pad(reach, gap, constant_values=-NONE), 2 * gap + 1)
        begin = max(0, int((near[lines].max(axis=1) - shape.start).max()) + gap)
        reach[lines] = np.maximum(reach[lines], begin + shape.end)
        begins.append(begin)
    return begins, int(reach.max())


@dataclass(frozen=True)
class _Figure:
    """A view's outline: its size, and its profile from the side (per row) and from above (per column)."""
    height: int
    width: int
    side: _Profile
    above: _Profile


@dataclass(frozen=True)
class _Row:
    """Views standing side by side: from the left, each one's left edge and how far its top lies below the row's;
    the row's size and its profile from above."""
    views: tuple[int, ...]
    xs: tuple[int, ...]
    drops: tuple[int, ...]
    width: int
    height: int
    above: _Profile


class Rows:
    """The outlines of one model's views (bool pictures at one scale, each cut to its box), to be laid out with
    `between` px between two of them and `edge` px to the picture's edge: any of the views, asked for any number
    of times (the rows found for one question serve the next)."""

    def __init__(self, outlines: list[np.ndarray], between: int, edge: int) -> None:
        self.figures = [_Figure(*outline.shape, _profile(outline), _profile(outline.T)) for outline in outlines]
        self.between, self.edge = between, edge
        self._narrowest: dict[frozenset[int], _Row] = {}     # per set of views: their narrowest row
        self._least: dict[frozenset[int], int] = {}          # ... and a width no row of theirs is narrower than

    def fits(self, views: list[int], scale: float) -> bool:
        """Whether the views can share a picture at `scale` (sides of it per outline pixel): the first way to
        share them out among rows that is small enough, where pack() looks for the smallest and works it out."""
        return bool(self._ways(views, int(1.0 / scale) - 2 * self.edge + 1, enough=True))

    def pack(self, views: list[int]) -> Layout:
        """The views as large as they fit in a square picture. They stand in their own order wherever that costs
        nothing; what room is left over lies evenly between the rows, and between a row's figures unless they
        were pushed together to fit."""
        side, rows, lefts = min((self._in_own_order(*self._worked_out(rows)) for _, rows in self._ways(views, NONE)),
                                key=lambda made: (made[0], [k for row in made[1] for k in row.views]))
        rows, lefts = self._spread(side, rows, lefts)
        tops, (_, tall) = self._stacked(rows, lefts)
        down = (side - tall) / (len(rows) + 1)
        scale = 1.0 / (side + 2 * self.edge)
        place = {k: ((self.edge + left + x) * scale, (self.edge + top + drop + (i + 1) * down) * scale)
                 for i, (row, left, top) in enumerate(zip(rows, lefts, tops))
                 for k, x, drop in zip(row.views, row.xs, row.drops)}
        return Layout(scale, [place[k] for k in views])

    def _row(self, views: tuple[int, ...], lifts: tuple[int, ...] | None = None) -> _Row:
        """The views standing in a row in this order, pushed together from the left: their feet on one line, but
        each `lifts[i]` px above it."""
        figures = [self.figures[k] for k in views]
        lifts = lifts or (0,) * len(views)
        height = max(figure.height + lift for figure, lift in zip(figures, lifts))
        drops = tuple(height - figure.height - lift for figure, lift in zip(figures, lifts))
        xs, _ = _pushed([figure.side for figure in figures], list(drops), self.between)
        return self._standing(views, tuple(xs), drops)

    def _standing(self, views: tuple[int, ...], xs: tuple[int, ...], drops: tuple[int, ...]) -> _Row:
        """The row of the views at these places."""
        figures = [self.figures[k] for k in views]
        width = max(x + figure.width for x, figure in zip(xs, figures))
        top = np.full(width, NONE, dtype=np.int64)
        bottom = np.full(width, -NONE, dtype=np.int64)
        for x, drop, figure in zip(xs, drops, figures):
            columns = slice(x, x + figure.width)
            top[columns] = np.minimum(top[columns], drop + figure.above.start)
            bottom[columns] = np.maximum(bottom[columns], drop + figure.above.end)
        return _Row(views, xs, drops, width, max(drop + figure.height for drop, figure in zip(drops, figures)),
                    _Profile(top, bottom))

    def _in_own_order(self, side: int, rows: list[_Row], lefts: list[int]) -> tuple[int, list[_Row], list[int]]:
        """Each row with its views in their own order - as far above the row's line as they were, the row about
        the middle it had - where the whole still fits its square of `side` px."""
        for i, row in enumerate(rows):
            lift = {k: row.height - self.figures[k].height - drop for k, drop in zip(row.views, row.drops)}
            ordered = self._row(tuple(sorted(lift)), tuple(lift[k] for k in sorted(lift)))
            there = [*rows[:i], ordered, *rows[i + 1:]]
            moved = [*lefts[:i], max(0, lefts[i] - (ordered.width - row.width) // 2), *lefts[i + 1:]]
            if max(self._stacked(there, moved)[1]) <= side:
                rows, lefts = there, moved
        return side, rows, lefts

    def _spread(self, side: int, rows: list[_Row], lefts: list[int]) -> tuple[list[_Row], list[int]]:
        """Each row as wide as the square of `side` px, what it lacks shared out evenly between its figures and
        beside them - or, where the rows only fit pushed together, as they are, in the square's middle."""
        def wider(row: _Row) -> _Row:
            room = (side - row.width) / (len(row.views) + 1)
            return self._standing(row.views, tuple(x + round((i + 1) * room) for i, x in enumerate(row.xs)), row.drops)

        spread = [wider(row) for row in rows]
        if self._stacked(spread, [0] * len(rows))[1][1] <= side:
            return spread, [0] * len(rows)
        wide = self._stacked(rows, lefts)[1][0]
        return rows, [left - min(lefts) + (side - wide) // 2 for left in lefts]

    def _narrowest_row(self, members: frozenset[int], under: int) -> _Row | None:
        """The members' narrowest row, in whichever order, when it is narrower than `under` px: else None, found
        without trying their orders where a row of all but one of them is that wide already (another view only
        widens a row)."""
        if self._least.get(members, 0) >= under:
            return None
        if members not in self._narrowest:
            for k in members:
                rest = members - {k}
                if rest and self._narrowest_row(rest, under) is None:
                    self._least[members] = self._least[rest]
                    return None
            row = min((self._row(order) for order in permutations(sorted(members))),
                      key=lambda row: (row.width, row.views))
            self._narrowest[members], self._least[members] = row, row.width
        row = self._narrowest[members]
        return row if row.width < under else None

    @staticmethod
    def _middled(rows: Sequence[_Row]) -> list[int]:
        """The rows' left edges with each in the middle of the widest."""
        widest = max(row.width for row in rows)
        return [(widest - row.width) // 2 for row in rows]

    def _stacked(self, rows: Sequence[_Row], lefts: list[int]) -> tuple[list[int], tuple[int, int]]:
        """The rows one under another, row i's left edge at `lefts[i]`, pushed together from the top -> their tops,
        and the width and the height of the whole."""
        tops, height = _pushed([row.above for row in rows], lefts, self.between)
        return tops, (max(left + row.width for left, row in zip(lefts, rows)) - min(lefts), height)

    def _ways(self, views: list[int], under: int, enough: bool = False) -> list[tuple[int, tuple[_Row, ...]]]:
        """The KEPT ways to share the views out among rows that need the smallest squares, each smaller than
        `under` px a side -> (the side, the rows from the top), smallest first. Every way is weighed: the row of
        the first view with any of the others, then of the first view left, and so on; before them the views as
        they come in even rows, which tell early what is too large. `enough`: the first way found will do."""
        kept: list[tuple[int, tuple[_Row, ...]]] = []

        def limit() -> int:
            return kept[-1][0] if len(kept) == KEPT else under

        def weigh(rows: tuple[_Row, ...]) -> bool:
            side = max(self._stacked(rows, self._middled(rows))[1])
            if side >= limit():
                return False
            kept.append((side, rows))
            kept.sort(key=lambda way: way[0])
            del kept[KEPT:]
            return enough

        def share(left: tuple[int, ...], rows: tuple[_Row, ...]) -> bool:
            if not left:
                return weigh(rows)
            first, rest = left[0], left[1:]
            tall = sum(row.height for row in rows)
            for count in range(len(rest) + 1):
                for others in combinations(rest, count):
                    row = self._narrowest_row(frozenset((first, *others)), limit())
                    if row is None or (tall + row.height) * (1.0 - NESTED) >= limit():
                        continue
                    if share(tuple(k for k in rest if k not in others), (*rows, row)):
                        return True
            return False

        for count in range(1, len(views) + 1):
            per = -(-len(views) // count)
            if weigh(tuple(self._row(tuple(views[i:i + per])) for i in range(0, len(views), per))):
                return kept
        share(tuple(views), ())
        return kept

    def _worked_out(self, rows: tuple[_Row, ...]) -> tuple[int, list[_Row], list[int]]:
        """A way's rows in the order that needs the smallest square, then each figure lifted and each row slid, one
        at a time and in ever smaller steps, wherever the square gets smaller (or, in the same square, the whole)
        -> the square's side, the rows and their left edges."""
        def size(rows: Sequence[_Row], lefts: list[int]) -> tuple[int, int]:
            wide, tall = self._stacked(rows, lefts)[1]
            return max(wide, tall), wide + tall

        rows = list(min(islice(permutations(rows), ORDERS), key=lambda order: size(order, self._middled(order))[0]))
        lefts = self._middled(rows)
        lifts = [[0] * len(row.views) for row in rows]
        best = size(rows, lefts)

        def nudge(value: int, room: int, put: Callable[[int], None]) -> None:
            """What put() sets, now `value`, moved within 0..room - by half the room, then by ever less - wherever
            that makes the whole smaller."""
            nonlocal best
            for halving in range(1, HALVINGS + 1):
                step = max(1, room >> halving)
                for trial in (value - step, value + step):
                    if 0 <= trial <= room:
                        put(trial)
                        now = size(rows, lefts)
                        if now < best:
                            best, value = now, trial
                        else:
                            put(value)

        def lift(i: int, j: int, by: int) -> None:
            lifts[i][j] = by
            rows[i] = self._row(rows[i].views, tuple(lifts[i]))

        def slide(i: int, to: int) -> None:
            lefts[i] = to

        settled = None
        while settled != best:
            settled = best
            for i in range(len(rows)):
                for j, k in enumerate(rows[i].views):
                    nudge(lifts[i][j], best[0] - self.figures[k].height, lambda by, i=i, j=j: lift(i, j, by))
                nudge(lefts[i], best[0] - rows[i].width, lambda to, i=i: slide(i, to))
        return best[0], rows, lefts
