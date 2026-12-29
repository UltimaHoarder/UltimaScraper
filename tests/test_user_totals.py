"""Users list totals: estimated from a sample when many match, exact otherwise."""

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from sqlalchemy.exc import OperationalError
from sqlmodel import select
from ultima_scraper_backend.services import user_totals
from ultima_scraper_backend.services.user_totals import (
    UserSample,
    UserTotals,
    estimate_totals,
    read_user_totals,
)
from ultima_scraper_db_archive import UserModel

QUERY = select(UserModel.id)
SAMPLE = UserSample([1, 2, 3], 134.0)


def session_with(*results):
    """A session whose statements return these rows, or raise these errors, in turn."""
    session = MagicMock()
    outcomes = [
        result if isinstance(result, Exception) else SimpleNamespace(one=lambda row=result: row)
        for result in results
    ]
    session.exec.side_effect = outcomes
    return session


def canceled(sqlstate="57014"):
    error = Exception("canceling statement due to statement timeout")
    error.sqlstate = sqlstate
    return OperationalError("SELECT", {}, error)


def test_an_estimate_keeps_the_digits_the_sample_can_vouch_for():
    big = estimate_totals((8137, 8130, 7, 102_770.0, 0), 134)
    assert (big.total, big.active, big.free, big.estimated) == (1_090_000, 1_090_000, 0, True)
    assert big.price_sum / big.total == pytest.approx(102_770 / 8137)
    assert estimate_totals((431, 431, 0, 0.0, 431), 134).total == 58_000
    assert estimate_totals((0, None, None, None, None), 134) == UserTotals(0, 0, 0, 0.0, 0, True)


def test_many_matches_are_never_counted_exactly():
    session = session_with((8137, 8137, 0, 100.0, 0))
    assert read_user_totals(session, QUERY, lambda: SAMPLE).estimated
    assert session.exec.call_count == 1
    assert "ANY (" in str(session.exec.call_args.args[0])


def test_a_rare_match_among_very_many_users_is_not_counted_exactly():
    session = session_with((56, 56, 0, 600.0, 0))
    totals = read_user_totals(session, QUERY, lambda: UserSample([1], 15_232.0))
    assert (totals.total, totals.estimated) == (900_000, True)
    assert session.exec.call_count == 1


def test_few_matches_are_counted_exactly():
    session = session_with((30, 30, 0, 5.0, 0), (4021, 4000, 21, 99.5, 7))
    assert read_user_totals(session, QUERY, lambda: SAMPLE) == UserTotals(4021, 4000, 21, 99.5, 7)
    assert "ANY (" not in str(session.exec.call_args.args[0])


def test_the_estimate_stands_in_when_the_exact_count_times_out():
    session = session_with((100, 100, 0, 5.0, 0), canceled())
    totals = read_user_totals(session, QUERY, lambda: SAMPLE)
    assert (totals.total, totals.estimated) == (13_000, True)
    session.rollback.assert_called_once()


@pytest.mark.parametrize(
    ("matches", "error"), [(3, canceled()), (100, canceled("53300"))]
)
def test_other_failures_are_reported(matches, error):
    session = session_with((matches, matches, 0, 0.0, 0), error)
    with pytest.raises(OperationalError):
        read_user_totals(session, QUERY, lambda: SAMPLE)


@pytest.mark.parametrize("sample", [None, lambda: None])
def test_small_sites_are_counted_exactly(sample):
    session = session_with((12, 11, 1, 50.0, 2))
    assert read_user_totals(session, QUERY, sample) == UserTotals(12, 11, 1, 50.0, 2)


def test_the_sample_is_shared_between_filters(monkeypatch):
    read = MagicMock(return_value=SAMPLE)
    monkeypatch.setattr(user_totals, "_read_sample", read)
    session = MagicMock()
    for _ in range(3):
        assert user_totals.user_sample(session, "shared", True) is SAMPLE
    user_totals.user_sample(session, "shared", False)
    assert read.call_count == 2
