# PulseOps AI

AI-powered operations and automation hub. The site is a vanilla HTML, CSS, and JavaScript dashboard that sends workflow runs to an n8n Cloud webhook, shows the AI result, and keeps an audit log in the browser.

**Live site:** https://hlamulo-ndhlovu.github.io/PulseOps-AI/

## What it does

- Telemetry dashboard with run counts, latency, quota, success rate, and a 7-day activity chart
- Workflow builder for lead triage, support ticket classification, and invoice extraction
- Live n8n execution, with a Demo / Mock Mode fallback
- Run inspector with request JSON, AI output, node trace, replay, and CSV export
- Role switcher for Admin, Operator, and Viewer

## Run locally

```powershell
py -m http.server 5500
```

Then open http://127.0.0.1:5500

Or double-click `start-pulseops.bat`.

In VS Code, press F5 and choose **Run PulseOps AI**.

## n8n

Import `n8n-workflow.json`, attach an OpenAI credential if needed, and publish the workflow.

Production webhook:

`https://hlamzin.app.n8n.cloud/webhook/pulseops`

The live site already points at that webhook. Mock Mode stays available if n8n is offline.

## Notes

Email draft, CRM, and Slack actions are prepared in the JSON result. They are not sent to those services from this demo. History and quota stay in the browser.
