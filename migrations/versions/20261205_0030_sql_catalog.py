"""数据库编写台：表字段快照与列语义（architecture.md 9.5）

Revision ID: 0030
Revises: 0029
Create Date: 2026-12-05
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0030"
down_revision: str | None = "0029"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE conn.sql_catalog_column (
          id uuid PRIMARY KEY,
          company_id uuid NOT NULL,
          connector_instance_id uuid NOT NULL REFERENCES conn.connector_instance(id),
          table_schema text NOT NULL,
          table_name text NOT NULL,
          column_name text NOT NULL,
          data_type text NOT NULL,
          is_nullable boolean NOT NULL DEFAULT true,
          ordinal integer NOT NULL DEFAULT 0,
          business_name text NOT NULL DEFAULT '',
          filterable boolean NOT NULL DEFAULT false,
          sensitive boolean NOT NULL DEFAULT false,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now(),
          UNIQUE (connector_instance_id, table_schema, table_name, column_name)
        )
        """
    )
    op.execute("ALTER TABLE conn.sql_catalog_column ENABLE ROW LEVEL SECURITY")
    op.execute(
        """
        CREATE POLICY sql_catalog_column_rls ON conn.sql_catalog_column
          USING (app_bypass_rls() OR company_id = ANY (app_company_ids()))
          WITH CHECK (app_bypass_rls() OR company_id = ANY (app_company_ids()))
        """
    )
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON conn.sql_catalog_column TO aip_app")


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS conn.sql_catalog_column CASCADE")
