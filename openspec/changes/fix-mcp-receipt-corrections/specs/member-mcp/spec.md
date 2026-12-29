## ADDED Requirements

### Requirement: Reconcile covered dues without adding receipts
The server SHALL restrict direct corrections to administrators with write access, require a reason and request key, audit the original and new amounts and preserve the original receipt identity.

#### Scenario: An existing transfer includes the processing difference
- **WHEN** a single clean bank allocation and full national credit cover the published fee and the documented transfer is exactly five lei lower
- **THEN** the administrator can reduce the receipt and allocation to match the statement, retaining the booking date or moving it forward one day and settling the published base

#### Scenario: A full card payment overlaps direct national payment
- **WHEN** an administrator identifies a family pair and fresh national evidence shows full duplicate coverage for the source national component and no payment for the recipient
- **THEN** the exact excess can settle the recipient's base from the same receipt, preserving full source coverage and the original checkout

#### Scenario: Repeat or conflict
- **WHEN** the key is replayed or the expected amounts, members, period or payment state no longer match
- **THEN** no additional change is applied
