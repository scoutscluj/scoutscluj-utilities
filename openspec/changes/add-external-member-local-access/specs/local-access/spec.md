## ADDED Requirements

### Requirement: Explicit external identity approval

The system SHALL allow only a current enabled super administrator to preview and approve an exact active adult identity from another center, with a reason and a confirmed current preview. Approval SHALL NOT grant elevated application roles.

#### Scenario: Approve before the first login

- **GIVEN** an active adult belongs to Deva in Membri Scout and has never logged in locally
- **WHEN** a super administrator previews their exact numeric Orgo ID or member card ID and confirms their identity, local category and reason
- **THEN** one local member is approved for Cluj
- **AND** their first verified login associates with that same Orgo identity
- **AND** their original center is retained and their global roles remain empty.

#### Scenario: Invalid or unauthorized approval

- **WHEN** an actor without current super-admin permission attempts to list, preview, approve or revoke external access
- **THEN** the API denies access independently of the frontend
- **AND** incomplete, ambiguous, inactive, underage, stale or already approved identities cannot be approved.

### Requirement: Approval-aware synchronization

The system SHALL retain local approval and local mandates across refreshes, fetch approved external identities individually, and enforce upstream active status independently of approval.

#### Scenario: External person remains active

- **GIVEN** a Deva member has local Cluj approval and a local leadership mandate
- **WHEN** the Cluj roster and the member's exact identity refresh
- **THEN** their approval, local category and local mandate remain
- **AND** their source profile is updated without importing Deva mandates or writing local changes back to Deva.

#### Scenario: External identity is inactive or missing

- **GIVEN** a locally approved adult becomes inactive or is no longer found by their exact source ID
- **WHEN** identity verification or roster refresh confirms that state
- **THEN** their local account access and active mandates are disabled
- **AND** approval history is retained.

#### Scenario: Other members from the source center

- **GIVEN** a member belongs to another center and has no current local approval
- **WHEN** their identity is verified
- **THEN** they receive no local member access.

### Requirement: Revocation and audit

The system SHALL let a current enabled super administrator revoke local approval atomically, deny disabled external accounts on subsequent authenticated requests, and record approval and revocation in the central audit journal.

#### Scenario: Revoke an authenticated person

- **GIVEN** an approved external person is authenticated and has local mandates
- **WHEN** the super administrator confirms revocation
- **THEN** approval is disabled and active local mandates end
- **AND** subsequent authenticated access is denied even for previously coordinated activities
- **AND** login or refresh cannot silently restore approval or ended mandates
- **AND** the audit identifies the actor and affected member.

#### Scenario: Reapprove a previously revoked person

- **WHEN** a super administrator previews and approves that exact active identity again
- **THEN** the existing local member is reused
- **AND** global roles remain empty and ended mandates remain ended.
