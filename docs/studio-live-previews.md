# Live Studio repair previews

Set the operator environment before starting the repair host. In PowerShell use the following command in the host session.

```powershell
$env:UC03_LIVE_PREVIEWS = '1'
```

Use the existing admitted Calculator profile with the exact Gemini OpenAI chat endpoint and model `gemini-3.5-flash-lite`. Keep credentials host-only. If the host injects an environment explicitly, pass the setting there. Restart the host without this setting to disable live previews.

Open the prepared Calculator target in Fix bug. Submit the goal, observed behavior and expected behavior. During the specialist model call, Studio can display provisional text before the first period, then replace it with validated activity. Docker setup, approval and checks show runtime events, not generated text.

Only an eligible turn with an initial public commentary field can preview text. A provider may skip that field or deliver the entire field in one chunk. Studio never simulates typing or sends an extra request. A disconnect removes provisional text and restores only confirmed history. The existing proposal, usage and human approval checks still apply.
