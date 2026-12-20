# Live Studio repair previews

Set the operator environment before starting the repair host. In PowerShell use the following command in the host session.

```powershell
$env:UC03_LIVE_PREVIEWS = '1'
```

Use an admitted Calculator profile with one of these exact chat routes.

- Gemini at https://generativelanguage.googleapis.com/v1beta/openai/chat/completions with gemini-3.5-flash-lite
- Groq at https://api.groq.com/openai/v1/chat/completions with openai/gpt-oss-120b or openai/gpt-oss-20b

Groq can buffer strict JSON until generation finishes. When it sends a single content chunk you may see just one brief preview before the final result. Reasoning and proposal fields stay out of the preview.

Keep credentials host-only. If the host injects an environment explicitly, pass the setting there. Restart the host without this setting to disable live previews.

Open the prepared Calculator target in Fix bug. Submit the goal, observed behavior and expected behavior. During the specialist model call, Studio can display provisional text before the first period, then replace it with validated activity. Docker setup, approval and checks show runtime events, not generated text.

Only an eligible turn with an initial public commentary field can preview text. A provider may skip that field or deliver the entire field in one chunk. Studio never simulates typing or sends an extra request. A disconnect removes provisional text and restores only confirmed history. The existing proposal, usage and human approval checks still apply.
