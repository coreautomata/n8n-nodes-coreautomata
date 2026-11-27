# Changelog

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
