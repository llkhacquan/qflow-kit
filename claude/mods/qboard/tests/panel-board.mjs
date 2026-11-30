export const PANEL_BOARD = 
{
  "session": "sess-1",
  "next": 1,
  "items": [],
  "panel": {
    "title": "task-flow  ABC-1234",
    "status": "in_progress",
    "sections": [
      { "id": "phases", "type": "steps", "items": [
        { "label": "ticket", "status": "complete" },
        { "label": "review 2/4", "status": "in_progress" },
        { "label": "merge", "status": "pending" }
      ] },
      { "id": "pr", "type": "kv", "rows": [["PR", "#1042 approved"], ["CI", "green"]] },
      { "id": "ci", "type": "actions", "buttons": [{ "action": "retry-ci", "label": "retry CI" }] }
    ]
  }
}
