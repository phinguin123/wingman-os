#!/bin/sh
# Runs once, on the first start of an empty `pgdata` volume.
# Synapse requires C collation; the bridges and Wingman are happy with defaults.
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<-SQL
	CREATE DATABASE synapse ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0 OWNER "$POSTGRES_USER";
	CREATE DATABASE mautrix_instagram OWNER "$POSTGRES_USER";
	CREATE DATABASE mautrix_discord OWNER "$POSTGRES_USER";
	CREATE DATABASE wingman OWNER "$POSTGRES_USER";
SQL
