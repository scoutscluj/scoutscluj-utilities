## ADDED Requirements

### Requirement: Dedicated council management

The application SHALL expose an Admin council page backed by existing council mandates. It SHALL list current mandates and allow only superadministrators to add eligible linked active adult members, optionally set expiry, and end mandates. Council members SHALL be able to consult the roster.

#### Scenario: Record a council member

- **WHEN** an authorized membership manager adds an eligible adult with a linked account
- **THEN** the application records one council mandate and an audit entry
- **AND** the member appears in the council list without a separate manual role edit.

#### Scenario: Unauthorized membership change

- **WHEN** an actor outside the approved membership-management policy attempts to add or remove a council member
- **THEN** the API rejects the action and changes no mandate.

### Requirement: Council-wide operational access

An enabled account with a valid active council mandate and active verified membership SHALL have full operational access throughout the local center, including both Cluj and Florești. This SHALL include members, units, admissions, adult document downloads and validation, fees, finance, activities, activity registrations, kitchen planning, inventory, parental consents, notifications and the audit journal. API authorization, frontend navigation and module-specific checks SHALL use the same council decision. Technical account and role management and council membership management SHALL remain restricted to superadministrators.

#### Scenario: Council member reviews adult documents

- **GIVEN** an eligible account has an active council mandate and no manually assigned administrator role
- **WHEN** the member opens an adult dossier and validates a current document
- **THEN** the application authorizes both operations and records the normal document audit events.

#### Scenario: Council member accesses finance

- **GIVEN** an eligible account has an active council mandate and no manually assigned finance role
- **WHEN** the member uses financial administration
- **THEN** the application authorizes the same operational actions as a finance manager.

#### Scenario: Existing mandate

- **GIVEN** an eligible account already has a valid council mandate
- **WHEN** the feature is released
- **THEN** its council access works without re-adding the mandate or granting permanent manual roles.

### Requirement: Current and attributable council authority

Council access SHALL be derived from currently valid mandates and verified enabled identities, preserving grant provenance and existing mandate validity rules. Ending or expiry of a mandate, or suspension or withdrawal of membership, SHALL revoke derived access on subsequent requests, including existing sessions. Independent grants SHALL be preserved. Membership changes SHALL be audited.

#### Scenario: Mandate ends during an open session

- **WHEN** the last valid council mandate ends or expires
- **THEN** subsequent requests cannot use council-derived access
- **AND** independent current grants remain effective.

#### Scenario: Disabled account

- **GIVEN** an account is disabled or its associated membership is inactive
- **WHEN** it attempts to use a council mandate
- **THEN** the application grants no council-derived authority.
