## ADDED Requirements

### Requirement: Reassign an existing card receipt across Orgo identities
Resurse SHALL expose a limited diagnostic to administrators and require a writable grant and owner confirmation for a single full card allocation correction between matching identities in one period.

#### Scenario: Confirmed replacement
- **WHEN** the administrator confirms an unchanged eligible allocation from an inactive identity to its unpaid active replacement
- **THEN** reverse the old allocation and allocate the same receipt atomically, recording the historical member link and audit
- **AND** keep the original checkout and accounts unchanged

#### Scenario: Duplicate or stale correction
- **WHEN** the source has been reversed, the payment is disputed or the target balance changed
- **THEN** leave the ledger and member records unchanged

### Requirement: Orgo synchronization protects payable identities
Resurse SHALL retain confirmed historical identities as inactive and prevent automatic activation of another Orgo ID with the same normalized full name and birth date as an active member.

#### Scenario: New Orgo identity
- **WHEN** a matching active identity already exists
- **THEN** hold the incoming activation for review without transferring access or payments

#### Scenario: Inactive identity with payment
- **WHEN** the same period has a payment on a matching inactive identity
- **THEN** block another online dues checkout pending reconciliation
