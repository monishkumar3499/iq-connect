# IQ Connect: local setup

Run IQ Connect on your own PC and use it from Claude Desktop. Full details and
troubleshooting are in [README.md section 15.1](README.md#151-user-local-testing-setup-all-three-platforms-in-claude-desktop-no-tunnel).

**You need:** Docker in WSL (Ubuntu), Node.js 18+ (`node --version`), and Claude Desktop.

## 1. Server settings

Copy the template in the project folder:

```
cp .env.example .env
```

In `.env`, set at least:

```
APP_ENV=dev
PUBLIC_BASE_URL=http://localhost
POSTGRES_PASSWORD=<any password>
```

Microsoft SSO on any platform also needs `ENTRA_CLIENT_ID` and `ENTRA_CLIENT_SECRET`. You can
instead enter the Microsoft app later at http://localhost/app/setup/microsoft. Never put
tokens or client secrets of your own in `.env`.

## 2. Start the app

In a WSL terminal, in the project folder:

```
docker compose up --build -d
```

Every service should report `Healthy`. Keep a WSL window open while you test, because Docker
stops when the last one closes.

## 3. Your sign-in details

Copy the template:

```
cp local-test.env.example local-test.env
```

`local-test.env` stays in the project folder. It is never committed and never goes into the
image. In it:

- `IQ_USER_EMAIL`: the email you sign in to the web app with.
- `WAREHOUSE_PLATFORM`: `fabric`, `databricks` or `snowflake`. This picks the warehouse the
  connection uses.
- Fill in the block for that platform. You may fill in all three and switch with
  `WAREHOUSE_PLATFORM`.
- Optional: `FABRIC_SEMANTIC_MODEL`. Semantic models always come from Fabric, whatever the
  warehouse platform.

| Platform | Works from the file alone | Needs a browser sign-in once |
|---|---|---|
| Fabric | `FABRIC_AUTH=service_principal` | `sso` |
| Databricks | `DATABRICKS_AUTH=pat` | `sso`, `databricks_oauth` |
| Snowflake | none | `snowflake_oauth`, `sso` |

## 4. Create the connection

```
docker compose run --rm iq-seed
```

It prints one line per step:

- `[ ok ]`: the step worked.
- `[ todo ] ... needs a browser once`: open the link it prints, sign in, then run the command
  again.
- `[ FAIL ]`: the reason is on the line. Fix the value in `local-test.env` and run the
  command again.

When it finishes, it prints a block of JSON for Claude Desktop. Running it again is safe. To
replace a saved token or secret:

```
docker compose run --rm iq-seed --sign-in-again
```

## 5. Add it to Claude Desktop

In Claude Desktop, open **Settings → Developer → Edit Config**. That opens the config file:

- Normal installer: `%APPDATA%\Claude\claude_desktop_config.json`
- Microsoft Store: `%LOCALAPPDATA%\Packages\Claude_pzs8sxrjxfjjc\LocalCache\Roaming\Claude\claude_desktop_config.json`

Paste the printed entry inside `mcpServers`, next to any servers already there:

```json
{
  "mcpServers": {
    "iq-connect-local": {
      "command": "npx",
      "args": ["-y", "mcp-remote@0.16.6", "http://localhost/<platform>/mcp/<connection id>", "--allow-http"]
    }
  }
}
```

Quit Claude Desktop from the tray icon, then start it again. A browser tab opens: sign in as
`IQ_USER_EMAIL` and press **Allow**. The connection now appears under the tools icon in a
chat.

**Switching platform:** change `WAREHOUSE_PLATFORM`, run step 4 again, replace the URL in the
`iq-connect-local` entry with the new one, and restart Claude Desktop.
