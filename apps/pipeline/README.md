# Pipeline

A private place to see everything you are making: ideas, scripts, finished
pieces and what has gone out. Agents keep it current over MCP. You read, edit
and move things around, and can post through Delulu.

It is a separate app with its own Cloudflare Worker and D1 database, and never
reads Delulu's database. People sign in with their Delulu account and see the
workspaces they belong to.

## Try it

```sh
pnpm --filter @delulu/pipeline demo    # http://127.0.0.1:4190
```

This needs no accounts. It uses a stand-in for Delulu and Clerk, and starts empty
every time.

To run it against a local Delulu API instead, fill in both files and start both:

```sh
cp apps/pipeline/.dev.vars.example apps/pipeline/.dev.vars
echo 'VITE_CLERK_PUBLISHABLE_KEY=pk_test_...' > apps/pipeline/.env.local
echo 'VITE_DELULU_APP_URL=http://localhost:3000' >> apps/pipeline/.env.local
pnpm dev:pipeline                      # http://localhost:3010
```

Use the same Clerk development instance as that API. If file watching fails with
`ENOSPC`, prefix the command with `CHOKIDAR_USEPOLLING=1`.

## Deploy it

```sh
pnpm --filter @delulu/pipeline run deploy    # builds, migrates and deploys
```

Set `PIPELINE_WORKSPACES` in `wrangler.jsonc` to the workspace IDs that may use it.
While it is empty nobody can get in, and the page shows people their workspace ID
to copy. Deploy again after changing it. There are no secrets to set.

It runs at `pipeline.delulu.social`. Clerk shares a sign-in between subdomains of
`delulu.social`, so anyone signed in to Delulu is already signed in here. If the
Clerk dashboard has an allowed subdomains list, add `pipeline` to it. The content
security policy in `public/_headers` names that Clerk instance too.

## Who can do what

- Pipeline never decides who someone is. It passes their short-lived Clerk
  session to Delulu's API, which checks it and lists their workspaces. The answer
  is kept for at most a minute, so a removed member loses access within that time.
- Owners, admins and editors can use a workspace. Viewers and approvers cannot.
- Only owners and admins can create or revoke agent tokens. A token works in the
  workspace it was made in.
- Deleting a workspace in Delulu does not end its agent tokens, because agents have
  no Delulu session to check. Take it out of `PIPELINE_WORKSPACES` and deploy. If
  that is `*`, first replace it with the IDs that should stay open.

## Connect an agent

In Settings, an owner or admin creates a token for each agent and copies the MCP
config it shows. Any client that supports a remote MCP server with a bearer header
works:

```json
{
  "mcpServers": {
    "pipeline": {
      "type": "http",
      "url": "https://pipeline.delulu.social/mcp",
      "headers": { "Authorization": "Bearer dpl_..." }
    }
  }
}
```

| Tool | Use |
| --- | --- |
| `get_overview` | Counts per stage and recent activity |
| `list_content`, `get_content` | Find and read content |
| `add_content` | Track something new. `externalKey` makes repeats safe |
| `update_content` | Edit, move to another stage or archive |
| `list_docs`, `get_doc`, `save_doc` | Positioning, voice and other reference docs |

Agents cannot post, delete, or see tokens and settings. OAuth is not supported,
so clients that only offer an OAuth sign-in cannot connect.

## How it behaves

- **Stages:** Idea, Scripting, Created, Scheduled, Posted. Created means finished
  and not yet posted.
- **Edits never overwrite each other.** Changing a title, positioning, script or
  post text needs the version you read. An agent with an old copy is told to read
  again. You are asked which version to keep.
- **Scripts stay exact.** The visual editor saves plain Markdown. Text it cannot
  represent (HTML, footnotes, front matter, linked images) opens as Markdown source
  instead.
- **Posting happens once.** The browser makes an ID for each attempt, the request
  is saved under it before it is sent, and Delulu deduplicates by it. If a reply is
  lost, sending again from that browser, even after closing the form or the page,
  shows the saved attempt instead of making another. Check again
  looks for the post in Delulu, and if it is not there repeats the same request.
  Only the sender can repeat it, because it goes out with their role. Dismissing an unconfirmed post makes room for another, so it warns first.
- **Status follows Delulu while someone has Pipeline open.** A schedule or a
  published post moves the card, checked about once a minute. With no page open,
  nothing is signed in to ask Delulu, so an agent can read an old stage until then.

Posts go out as the person who sends them, with their role and Delulu's approval
rules. Media comes from the Delulu library.

## Check a change

```sh
pnpm turbo test --filter=@delulu/pipeline
pnpm --filter @delulu/pipeline typecheck
pnpm --filter @delulu/pipeline test:browser
```
