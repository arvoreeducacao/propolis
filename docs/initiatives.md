# Initiatives

An initiative is a period of planned work: a name, a first and a last day, notes and links. Its work is split into streams, and each task has a stream, an owner, a week and a status. The board shows people (or streams) in rows and weeks in columns, so it is easy to see who pulls what each week and who is free.

## Pieces

- **Stream:** a line of work inside the initiative, with a color, a goal, what it waits on and an at-risk flag.
- **Task:** numbered inside its initiative (`T-8`). Status is `todo`, `doing`, `blocked` or `done`; a task without an owner is free for anyone to pick. A task keeps a size, what blocks it, what it depends on, cautions, a pull request, a checklist, links, linked requests and a history of every change.
- **Milestone:** a dated goal with an owner, a status (`planned`, `on_track`, `at_risk`, `off_track`, `done`), notes and a link. A milestone without an initiative is shared by every initiative and shows on all of them.
- **Linked requests:** a task can link requests from any board, so a card shows how many requests it carries.

## API

Every route needs a signed-in session.

- `GET /api/initiatives`, `POST /api/initiatives`, `GET /api/initiatives/{id}`, `PATCH /api/initiatives/{id}`
- `POST /api/initiatives/{id}/streams`, `PATCH /api/initiatives/{id}/streams/{streamId}`
- `POST /api/initiatives/{id}/tasks`, `GET|PATCH /api/initiatives/{id}/tasks/{number}`
- `POST /api/initiatives/{id}/tasks/{number}/comments`
- `POST /api/initiatives/{id}/tasks/{number}/checklist`, `PATCH|DELETE .../checklist/{index}`
- `POST /api/initiatives/{id}/tasks/{number}/links`, `DELETE .../links/{index}`
- `POST /api/initiatives/{id}/tasks/{number}/requests`, `DELETE .../requests/{requestId}`
- `GET /api/milestones?initiative={id}`, `POST /api/milestones`, `PATCH /api/milestones/{id}`

## MCP tools

Offered to tokens that are not limited to one board: `list_initiatives`, `get_initiative`, `create_initiative`, `update_initiative`, `list_tasks`, `get_task`, `create_task`, `update_task`, `pick_task`, `comment_task`, `link_task`, `check_task`, `list_milestones`, `create_milestone`, `update_milestone`.

People are named by email, Slack user id or `"me"`, the person in the actor header. Every change made through MCP goes into the task history under that person.

## Import file

`pnpm run import:initiatives -- --file initiatives.json` reads this shape. People are matched by email; unknown emails become new people with the name from `people`.

```json
{
  "schemaVersion": 1,
  "people": [{ "email": "ana@example.com", "name": "Ana" }],
  "initiatives": [
    {
      "id": "reader-revamp",
      "name": "Reader Revamp",
      "description": "Goal and notes",
      "startsOn": "2030-01-07",
      "endsOn": "2030-02-15",
      "status": "active",
      "links": [{ "url": "https://example.com/plan", "title": "Plan" }],
      "streams": [{ "key": "s1", "name": "Profile", "goal": "", "color": "#3A9D74" }],
      "tasks": [
        {
          "number": 1,
          "stream": "s1",
          "title": "Profile page",
          "status": "doing",
          "owner": "ana@example.com",
          "week": "2030-01-07",
          "checklist": [{ "text": "Empty state", "done": false }],
          "links": [],
          "requests": ["REQ-12"],
          "events": [{ "kind": "created", "at": "2030-01-02T10:00:00.000Z", "actor": "ana@example.com" }]
        }
      ]
    }
  ],
  "milestones": [{ "title": "Demo", "dueOn": "2030-01-11", "status": "planned" }]
}
```
