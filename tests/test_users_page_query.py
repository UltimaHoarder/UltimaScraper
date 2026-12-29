from datetime import UTC, datetime

import pytest
from sqlalchemy import create_engine
from sqlalchemy.dialects import postgresql
from sqlalchemy.schema import CreateIndex, CreateTable
from sqlmodel import Session, select
from ultima_scraper_backend.api.routes.users import (
    load_user_rows,
    read_staged_page,
    user_page_ids,
    user_sort_stages,
)
from ultima_scraper_db_archive import UserInfoModel, UserModel


@pytest.mark.parametrize("descending", [True, False])
def test_narrow_page_preserves_filters_order_and_missing_info(descending):
    engine = create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(CreateTable(UserModel.__table__))
        conn.execute(CreateTable(UserInfoModel.__table__))
        conn.execute(
            UserModel.__table__.insert(),
            [
                {
                    "id": i,
                    "username": f"user{i}",
                    "active": i != 4,
                    "created_at": datetime(2026, 1, i, tzinfo=UTC),
                }
                for i in range(1, 5)
            ],
        )
        conn.execute(
            UserInfoModel.__table__.insert(),
            [{"id": i, "user_id": i, "price": float(i)} for i in (1, 3)],
        )
        sort = user_sort_stages("created_at", descending)[0].order
        original = (
            select(UserModel, UserInfoModel)
            .outerjoin(UserInfoModel, UserModel.id == UserInfoModel.user_id)
            .where(UserModel.active.is_(True))
            .order_by(sort)
        )
        expected = conn.execute(original.offset(1).limit(2)).all()
        actual = conn.execute(user_page_ids(original, sort, 1, 2)).scalars().all()
        assert actual == [row[0] for row in expected]
        assert len(actual) == 2
        assert any(row._mapping["user_id"] is None for row in expected)
        with Session(conn) as session:
            loaded = load_user_rows(session, actual)
        assert [user.id for user, _info in loaded] == actual
        assert [info is None for _user, info in loaded] == [
            row._mapping["user_id"] is None for row in expected
        ]
    engine.dispose()


@pytest.mark.parametrize(
    ("descending", "order"), [(True, "DESC NULLS LAST"), (False, "ASC NULLS FIRST")]
)
def test_newest_users_are_read_in_the_order_of_the_created_at_index(descending, order):
    """Any other NULLS placement makes PostgreSQL sort every user and time out."""
    sort = user_sort_stages("created_at", descending)[0].order
    query = (
        select(UserModel, UserInfoModel)
        .outerjoin(UserInfoModel, UserModel.id == UserInfoModel.user_id)
        .where(UserInfoModel.price >= 1)
        .order_by(sort)
    )
    sql = str(
        user_page_ids(query, sort, 0, 51, profile_probe=True).compile(
            dialect=postgresql.dialect()
        )
    )
    assert f"ORDER BY users.created_at {order}" in sql
    assert "LATERAL" in sql and "profile_probe.price" in sql


VALUES = {1: 0, 2: 5, 3: 0, 4: 9, 5: 0, 6: 7}
# User 7 has no info row yet; users 1 and 5 were never checked.
CHECKED = {2: 12, 3: 10, 4: 15, 6: 11, 7: 14}


@pytest.fixture
def people():
    engine = create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(CreateTable(UserModel.__table__))
        conn.execute(CreateTable(UserInfoModel.__table__))
        conn.execute(
            UserModel.__table__.insert(),
            [
                {
                    "id": i,
                    "username": f"user{i}",
                    "created_at": datetime(2026, 1, i, tzinfo=UTC),
                    "updated_at": datetime(2026, 3, 1, tzinfo=UTC),
                    "last_checked_at": datetime(2026, 2, CHECKED[i], tzinfo=UTC)
                    if i in CHECKED
                    else None,
                }
                for i in range(1, 8)
            ],
        )
        conn.execute(
            UserInfoModel.__table__.insert(),
            [
                {"id": i, "user_id": i, "price": value, "post_count": value}
                for i, value in VALUES.items()
            ],
        )
        yield conn
    engine.dispose()


def read_ids(conn, stages, offset, limit):
    def page(stage, start, size):
        query = select(UserModel, UserInfoModel).outerjoin(
            UserInfoModel, UserModel.id == UserInfoModel.user_id
        )
        if stage.where is not None:
            query = query.where(stage.where)
        ids = user_page_ids(query.order_by(stage.order), stage.order, start, size)
        return conn.execute(ids).scalars().all()

    return read_staged_page(
        stages, offset, limit, page, lambda stage, most: len(page(stage, 0, most))
    )


@pytest.mark.parametrize(
    ("sort_by", "descending", "expected"),
    [
        ("price", True, [4, 6, 2, 1, 3, 5, 7]),
        ("price", False, [1, 3, 5, 7, 2, 6, 4]),
        ("post_count", True, [4, 6, 2, 1, 3, 5, 7]),
        ("post_count", False, [1, 3, 5, 7, 2, 6, 4]),
        # Never checked comes last either way, whatever its updated_at says.
        ("last_checked_at", True, [4, 7, 2, 6, 3, 1, 5]),
        ("last_checked_at", False, [3, 6, 2, 7, 4, 1, 5]),
        ("created_at", True, [7, 6, 5, 4, 3, 2, 1]),
        ("id", False, [1, 2, 3, 4, 5, 6, 7]),
        ("username", True, [7, 6, 5, 4, 3, 2, 1]),
    ],
)
def test_staged_pages_never_skip_or_repeat_a_user(people, sort_by, descending, expected):
    stages = user_sort_stages(sort_by, descending)
    for limit in range(1, 9):
        for offset in range(9):
            assert (
                read_ids(people, stages, offset, limit) == expected[offset : offset + limit]
            ), (offset, limit)


def test_a_minimum_leaves_out_the_users_without_a_value(people):
    """Looking for free creators with a price above zero would read every user."""
    assert len(user_sort_stages("price", True, min_price=1)) == 1
    assert len(user_sort_stages("post_count", True, min_post_count=1)) == 1
    assert len(user_sort_stages("price", True, min_post_count=1)) == 2
    assert len(user_sort_stages("price", True, min_price=0)) == 2


@pytest.mark.parametrize(
    ("sort_by", "index", "definition"),
    [
        ("price", "idx_user_infos_price_paid", "(price) WHERE price > 0"),
        ("post_count", "idx_user_infos_post_count_present", "(post_count) WHERE post_count > 0"),
        (
            "last_checked_at",
            "idx_users_last_checked_coalesce",
            "(COALESCE(last_checked_at, updated_at) DESC NULLS LAST)",
        ),
    ],
)
def test_the_first_stage_matches_an_index(sort_by, index, definition):
    tables = (UserModel.__table__, UserInfoModel.__table__)
    found = next(i for table in tables for i in table.indexes if i.name == index)
    assert definition in str(CreateIndex(found).compile(dialect=postgresql.dialect()))
    stage = user_sort_stages(sort_by, True)[0]
    order = str(stage.order.compile(dialect=postgresql.dialect()))
    if sort_by == "last_checked_at":
        assert order == "coalesce(users.last_checked_at, users.updated_at) DESC NULLS LAST"
    else:
        # Read backwards, an ascending index gives a plain descending order.
        assert order == f"user_infos.{sort_by} DESC"
        assert str(stage.where).startswith(f"user_infos.{sort_by} > ")


def test_creators_with_media_but_no_posts_come_from_their_own_index(people):
    """Looking for them among millions of creators in ID order timed out."""
    stages = user_sort_stages("post_count", False, min_video_count=1)
    index = next(
        i for i in UserInfoModel.__table__.indexes if i.name == "idx_user_infos_media_without_posts"
    )
    definition = str(CreateIndex(index).compile(dialect=postgresql.dialect()))
    assert "(user_id) WHERE post_count <= 0 AND (video_count > 0 OR image_count > 0)" in definition
    where = str(
        stages[0].where.compile(
            dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}
        )
    ).replace("user_infos.", "")
    assert where == "post_count <= 0 AND (video_count > 0 OR image_count > 0)"

    people.execute(UserInfoModel.__table__.update().values(video_count=2))
    # User 7 has no info row, so no videos either.
    assert read_ids(people, stages, 0, 10) == [1, 3, 5, 2, 6, 4]
    descending = user_sort_stages("post_count", True, min_image_count=1, min_video_count=1)
    assert read_ids(people, descending, 0, 10) == [4, 6, 2, 1, 3, 5]
    assert [read_ids(people, stages, n, 1) for n in range(6)] == [[1], [3], [5], [2], [6], [4]]
