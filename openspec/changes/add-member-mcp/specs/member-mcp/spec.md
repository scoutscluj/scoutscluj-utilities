## ADDED Requirements

### Requirement: Individual MCP access
The platform SHALL expose a configurable Streamable HTTP MCP endpoint at `/api/mcp` and use OAuth authorization tied to the signed-in, eligible local account. The grant SHALL be specific to the client, resource and permissions, expire and be revocable from the profile.

#### Scenario: Connect an assistant
- **WHEN** a client requests the protected endpoint without a credential
- **THEN** the server returns a Bearer challenge with protected resource metadata
- **AND** the member can authenticate through Orgo, review the client and permissions, and grant or deny access through authorization code flow with PKCE S256.

#### Scenario: Reject invalid credentials
- **WHEN** a caller presents an application session cookie alone, an Orgo token, or an expired, revoked or wrong-audience MCP token
- **THEN** no tool data is disclosed and no operation runs.

#### Scenario: Disconnect one client
- **WHEN** a member revokes one connection in the application
- **THEN** subsequent calls and pending confirmations for that connection fail
- **AND** other valid connections retain their independent permissions.

### Requirement: Current domain permissions
The platform SHALL limit discovery and execution to the intersection of the current user's application permissions and the connection grant. It SHALL enforce the same route, service, object and field restrictions as the application, including local eligibility and active mandates.

#### Scenario: Access changes after discovery
- **GIVEN** a user previously saw a tool through a council mandate
- **WHEN** the mandate ends and the user has no independent permission
- **THEN** calling the tool by name is denied even with an unexpired token and a cached tool list.

#### Scenario: Out-of-scope record
- **WHEN** a leader provides a valid identifier outside their permitted scope
- **THEN** the request cannot disclose restricted details or change the record.

#### Scenario: Read-only grant
- **WHEN** a user grants only read access
- **THEN** no mutation or pending mutation can be created even if the user could perform it in the application.

### Requirement: Explicit operational tools
The server SHALL expose typed, Romanian-described tools for the workflows in the change's catalog covering profile, objectives, resources, calendars, activities, registrations, parental consent, inventory, kitchen, members, units, admissions, adult document status, Orgo synchronization, dues, finance, notifications, users and audit. Only explicitly registered operations SHALL be callable.

#### Scenario: Create a personal objective
- **WHEN** a member with write access provides a valid title, description, deadline and request key
- **THEN** the objective belongs to the authenticated member and is visible in the application
- **AND** the result identifies the saved objective.

#### Scenario: Reject arbitrary operations
- **WHEN** a client requests an unregistered operation, an arbitrary backend URL, a technical role change or an actor override
- **THEN** the server rejects the request before invoking any domain operation.

### Requirement: Minimal data disclosure
The platform SHALL return only approved fields in bounded, authorized results. It SHALL exclude private files, medical data, credentials, personal access links and raw provider payloads from responses, errors, caches and MCP logs.

#### Scenario: Review an adult dossier
- **WHEN** an authorized reviewer requests the status of an adult dossier
- **THEN** the tool returns the permitted status and an authenticated application page link without file contents or bearer credentials.

#### Scenario: Ambiguous member selection
- **WHEN** several authorized members match a search for a proposed action
- **THEN** the client receives minimal distinguishing information and no action is prepared until an exact target is selected.

### Requirement: Human confirmation for consequential actions
The platform SHALL require a separate in-app confirmation by the initiating account for operations affecting others, financial records, external writes, publication, message delivery or deletion. The application SHALL bind the preview to the original connection, operation, arguments, target state and a ten-minute expiry.

#### Scenario: Prepare a manual receipt
- **WHEN** an authorized operator requests a manual receipt
- **THEN** the server returns a pending reference and a protected preview with the payer, obligation, amount, payment method and effects
- **AND** neither preparation nor opening the link records the receipt
- **AND** the operator can confirm or decline in Resurse without exposing an approval tool to the agent.

#### Scenario: Invalid confirmation
- **WHEN** the approver differs, the grant or request expired, permission was withdrawn, the target changed or the request was declined
- **THEN** no mutation occurs and the original preview cannot be used to bypass a fresh check.

### Requirement: Traceable and safe retries
The platform SHALL bind a write request key to the connection, tool and normalized arguments, prevent duplicate execution, and record actor, client, tool, target, time, operation reference and outcome without raw payloads.

#### Scenario: Duplicate requests and simultaneous approvals
- **WHEN** the same write is retried or two valid confirmations arrive concurrently
- **THEN** the domain operation runs at most once and the caller can retrieve the existing result or pending state
- **AND** the same key with changed arguments is rejected.

#### Scenario: Uncertain external outcome
- **WHEN** a provider times out after a write may have reached it
- **THEN** the tool reports an unresolved state and uses the existing domain reconciliation path without replaying the write.

#### Scenario: Integration disabled
- **WHEN** the integration is disabled
- **THEN** new grants, tool calls and pending confirmations cannot execute
- **AND** the ordinary application remains operational.
