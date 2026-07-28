# Privacy

PyreLine is a local-first desktop application. It does not include built-in product analytics or telemetry.

## Data stored locally

For each selected workspace, PyreLine stores its SQLite database, logs, artifacts, endpoint configuration, and locally entered API Keys under the workspace's `.xinhuo/` directory. The `.xinhuo` name is retained as a compatibility path. Anyone with access to that directory may be able to read its contents, so protect the workspace with appropriate operating-system permissions and do not commit `.xinhuo/` to source control.

## Data sent to model providers

When a model is used, PyreLine sends the content required for that request—including relevant prompts, conversation context, and selected workspace content—to the endpoint configured by the user. That provider processes the data under its own terms and privacy policy. Use a local endpoint when data must not leave the device, and do not send secrets or regulated data to a provider that is not approved for that data.

## Network access

The desktop UI communicates with a loopback-only local server. Model requests and user-approved tool operations may access external networks. PyreLine does not operate a hosted account service in this source release.

## Removing local data

Exit PyreLine before removing a workspace's `.xinhuo/` directory. Removing it deletes PyreLine's local state for that workspace and cannot be undone unless a backup exists.
