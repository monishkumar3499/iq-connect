"""iq connections: one connection = warehouse + optional semantic model + instructions

Revision ID: 7c1d2e3f4a5b
Revises: 19b09767fa8f
Create Date: 2026-11-19 10:00:00

Adds `iq_connections`, `connections.iq_connection_id`, and a `slot` on credentials,
platform accounts and setup items (which connection part owns them). Every existing
connection becomes its own IqConnection (marked complete, default instructions), and its
sign-in, platform account and setup pick move to that connection's slot -- a sign-in shared
by several connections is copied, so each keeps working on its own. Ciphertexts are copied
as they are: their encryption context is (user, provider, account), not the slot.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op

import backend.shared.database

revision: str = "7c1d2e3f4a5b"
down_revision: str | None = "19b09767fa8f"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "iq_connections",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("org_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("warehouse_platform", sa.String(length=40), nullable=True),
        sa.Column("use_default_instructions", sa.Boolean(), server_default="true",
                  nullable=False),
        sa.Column("system_prompt", sa.Text(), server_default="", nullable=False),
        sa.Column("tool_instructions", sa.Text(), server_default="", nullable=False),
        sa.Column("guardrails", sa.Text(), server_default="", nullable=False),
        sa.Column("completed_at", backend.shared.database.UTCDateTime(), nullable=True),
        sa.Column("created_at", backend.shared.database.UTCDateTime(), nullable=False),
        sa.Column("updated_at", backend.shared.database.UTCDateTime(), nullable=False),
        sa.ForeignKeyConstraint(["org_id"], ["orgs.id"], name=op.f("fk_iq_connections_org_id_orgs"),
                                ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"],
                                name=op.f("fk_iq_connections_user_id_users"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_iq_connections")),
        sa.UniqueConstraint("user_id", "name", name=op.f("uq_iq_connections_user_id_name")),
    )
    op.create_index(op.f("ix_iq_connections_org_id"), "iq_connections", ["org_id"])
    op.create_index(op.f("ix_iq_connections_user_id"), "iq_connections", ["user_id"])

    op.add_column("connections", sa.Column("iq_connection_id", sa.Uuid(), nullable=True))
    op.create_index(op.f("ix_connections_iq_connection_id"), "connections", ["iq_connection_id"])
    op.create_foreign_key(op.f("fk_connections_iq_connection_id_iq_connections"), "connections",
                          "iq_connections", ["iq_connection_id"], ["id"], ondelete="CASCADE")

    for table, old_name, columns in (
        ("credentials", "uq_credentials_user_id_provider_account",
         ["user_id", "provider", "account", "slot"]),
        ("platform_accounts", "uq_platform_accounts_user_id_platform_address",
         ["user_id", "platform", "address", "slot"]),
        ("setup_items", "uq_setup_items_user_id_platform_workspace_id_resource_key",
         ["user_id", "platform", "workspace_id", "resource_key", "slot"]),
    ):
        op.add_column(table, sa.Column("slot", sa.String(length=80), server_default="",
                                       nullable=False))
        op.create_index(op.f(f"ix_{table}_slot"), table, ["slot"])
        op.drop_constraint(old_name, table, type_="unique")
        op.create_unique_constraint(op.f(f"uq_{table}_{'_'.join(columns)}"), table, columns)

    _move_existing_connections()


def _move_existing_connections() -> None:
    bind = op.get_bind()
    meta = sa.MetaData()
    connections = sa.Table("connections", meta, autoload_with=bind)
    credentials = sa.Table("credentials", meta, autoload_with=bind)
    accounts = sa.Table("platform_accounts", meta, autoload_with=bind)
    items = sa.Table("setup_items", meta, autoload_with=bind)
    iq = sa.Table("iq_connections", meta, autoload_with=bind)
    now = datetime.now(UTC).replace(tzinfo=None)

    rows = bind.execute(sa.select(connections).where(
        connections.c.iq_connection_id.is_(None))).mappings().all()
    uses: dict = {}
    for row in rows:
        if row["credential_id"] is not None:
            uses[row["credential_id"]] = uses.get(row["credential_id"], 0) + 1

    for row in rows:
        settings, scope = row["settings"] or {}, row["scope"] or {}
        model = bool(settings.get("semantic_models")) and not scope.get("catalog")
        iq_id = uuid.uuid4()
        slot = f"{iq_id}:{'model' if model else 'warehouse'}"
        bind.execute(iq.insert().values(
            id=iq_id, org_id=row["org_id"], user_id=row["user_id"], name=row["name"],
            warehouse_platform=row["platform"], use_default_instructions=True,
            system_prompt="", tool_instructions="", guardrails="",
            completed_at=row["created_at"] or now, created_at=row["created_at"] or now,
            updated_at=now))
        credential_id = row["credential_id"]
        if credential_id is not None:
            original = bind.execute(sa.select(credentials).where(
                credentials.c.id == credential_id)).mappings().one_or_none()
            if original is not None and original["slot"] == "" and uses[credential_id] == 1:
                bind.execute(credentials.update().where(credentials.c.id == credential_id)
                             .values(slot=slot))
                bind.execute(accounts.update().where(accounts.c.credential_id == credential_id,
                                                     accounts.c.slot == "").values(slot=slot))
            elif original is not None:
                copy_id = uuid.uuid4()
                bind.execute(credentials.insert().values(
                    **{**dict(original), "id": copy_id, "slot": slot}))
                for account in bind.execute(sa.select(accounts).where(
                        accounts.c.credential_id == credential_id)).mappings().all():
                    bind.execute(accounts.insert().values(
                        **{**dict(account), "id": uuid.uuid4(), "slot": slot,
                           "credential_id": copy_id}))
                credential_id = copy_id
        bind.execute(connections.update().where(connections.c.id == row["id"]).values(
            iq_connection_id=iq_id, credential_id=credential_id))
        bind.execute(items.update().where(items.c.connection_id == row["id"]).values(slot=slot))


def downgrade() -> None:
    # Copied sign-ins and per-connection picks would collide with the old unique rules:
    # keep only the person-wide ones.
    for table, old_name, old_columns, columns in (
        ("setup_items", "uq_setup_items_user_id_platform_workspace_id_resource_key",
         ["user_id", "platform", "workspace_id", "resource_key"],
         "user_id_platform_workspace_id_resource_key_slot"),
        ("platform_accounts", "uq_platform_accounts_user_id_platform_address",
         ["user_id", "platform", "address"], "user_id_platform_address_slot"),
        ("credentials", "uq_credentials_user_id_provider_account",
         ["user_id", "provider", "account"], "user_id_provider_account_slot"),
    ):
        op.execute(sa.text(f"DELETE FROM {table} WHERE slot <> '' AND EXISTS (SELECT 1 FROM "
                           f"{table} t2 WHERE t2.slot = '' AND " + " AND ".join(
                               f"t2.{c} = {table}.{c}" for c in old_columns) + ")"))
        op.drop_constraint(f"uq_{table}_{columns}", table, type_="unique")
        op.create_unique_constraint(old_name, table, old_columns)
        op.drop_index(op.f(f"ix_{table}_slot"), table_name=table)
        op.drop_column(table, "slot")
    op.drop_constraint(op.f("fk_connections_iq_connection_id_iq_connections"), "connections",
                       type_="foreignkey")
    op.drop_index(op.f("ix_connections_iq_connection_id"), table_name="connections")
    op.drop_column("connections", "iq_connection_id")
    op.drop_index(op.f("ix_iq_connections_user_id"), table_name="iq_connections")
    op.drop_index(op.f("ix_iq_connections_org_id"), table_name="iq_connections")
    op.drop_table("iq_connections")
