# Changelog

## 0.1.2

Follows the n8n UX guidelines for community nodes.

- **Run Plan > Get Many** (new): a project's run plans, newest first, with **Return All**,
  **Limit** (1 to 100) and a **Status** filter. CoreAutomata returns the 100 newest run plans
  at most, so **Return All** gets up to 100.
- **Intent Run > Create**: **Device ID** is now a resource locator. **From List** (the default)
  lists the chosen project's devices that accept intent runs and can be searched; **By ID**
  takes a device ID. The parameter keeps its name and the API still gets the plain ID, so saved
  workflows keep working.
- **Output** replaces **Simplify** on **Run Plan > Get**, **Run Plan > Get Many** and
  **Build > Get**: **Simplified** (the default), **Raw** (the full response) or
  **Selected Fields** (the fields you pick; the ID is always included). Saved workflows that
  used **Simplify** should pick **Output** again: they now get the Simplified output, and a
  workflow that had **Simplify** off needs **Raw**.
- Simplified output has at most 10 fields, most used first, with nested values flattened:
  run plans give `summary_total`, `summary_passed` and `summary_failed` instead of the
  `summary` object, and builds give `next_step_code` instead of the `next_step` object.
- **Breaking for workflows that had Simplify on (the default)**: the Simplified output is not
  the old Simplify output, and n8n gives no warning. On **Run Plan > Get**, Simplified no longer
  includes `project_id`, `job_id`, `target_kind`, `source` or `started_at`, and no longer has
  the `summary` object. On **Build > Get**, `next_step` (with its `board_url`) became
  `next_step_code`. Expressions such as `{{ $json.summary.failed }}`, `{{ $json.job_id }}`,
  `{{ $json.started_at }}` or `{{ $json.next_step.code }}` now evaluate to nothing. To keep
  them working, pick **Raw**, or **Selected Fields** with the keys they use (for example
  `summary`, `next_step`, `job_id`, `started_at`).
- Action names drop articles ("Get project", "Start run plan", "Get many run plans"), and
  operation descriptions name their resource.
- Messages name parameters in single quotes, say how to fix the input, and end with
  `[item N]` when they concern one input item. New checks stop an empty **Device ID** or
  **Folder** before anything is sent.

## 0.1.1

- CoreAutomata Trigger node: three more events, now that the API accepts them: discovery
  completed, case published and schedule skipped. The trigger now offers all eight events a
  project subscription can carry.
- The trigger's options (**Only Runs That Did Not Pass**, **Include Runs Started in the App**)
  apply to run plan and intent run events only; the descriptions now say so. Other events are
  not affected by them.

## 0.1.0

- CoreAutomata node: Project (Get, Get Many), Build (Upload, Get), Run Plan (Create, Estimate,
  Get, Get Report), Intent Run (Create, Get), Test Case (Get Many), Device (Get Many). Usable as
  an AI agent tool. Build > Get many is not in this release: the API has no build list route yet.
- CoreAutomata Trigger node: creates and removes its own event subscription and verifies
  Standard Webhooks signatures, the timestamp and the delivery channel; drops repeated
  deliveries. Events: run plan and intent run started and completed, build analyzed. Discovery
  completed, case published and schedule skipped come in a later release, once the API accepts
  them.
- CoreAutomata API credential (API key, https base URL).
