## ADDED Requirements

### Requirement: Recheck national dues
MCP SHALL let writable financial staff request a national status recheck for one active member's outstanding obligation. Resurse SHALL require owner confirmation before invoking the existing read-only Orgo verification and guarded local reconciliation.

#### Scenario: An existing receipt and a national payment
- **WHEN** the owner confirms the exact obligation with its unchanged ledger summary
- **THEN** the service reads Orgo without creating an external payment and applies only eligible national credit
- **AND** the caller cannot supply a payment amount or bypass an overlap

#### Scenario: Unauthorized collection
- **WHEN** a scoped collector or a read-only connection lists tools
- **THEN** national reconciliation is unavailable
