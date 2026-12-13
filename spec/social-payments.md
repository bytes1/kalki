# Cardano Preprod social payments

Kalki sends wallet-funded ADA and Cardano native assets between profiles. Publication and creator tips use ADA. Payment requests support both asset types and expire or close after independently verified fulfillment. Preprod activity is testnet activity.

## Authorization and privacy

- The owner opts in to receiving. A single active destination per profile has an immutable version and a supported key-controlled testnet address. A one-use CIP-8 challenge binds the session, profile, wallet identity, destination, purpose, origin, network, nonce, current version and expiry. Registering or replacing a destination requires fresh proofs from the account identity and the destination payment key. Disabling requires the account proof. A shared key can satisfy both proofs when its address is identical.
- A payment intent binds a payer, funding address, destination version, asset, amount, purpose and optional publication or request. The payer proves control of the funding key with a CIP-8 message bound to the account and intent. The app rechecks the destination, blocks, publication and request eligibility before reserving wallet submission. Only a CIP-30 payment-key witness can authorize spending. Delegated social keys have no payment scopes.
- Verified addresses are visible in payment flows and request links. On-chain payments are public. Kalki history is private to the parties. The public publication projection exposes only the sum of currently confirmed ADA receipts. Destination changes invalidate open request links and unsigned payments. Independent blockchain transfers remain possible.

## Construction and verification

- The Windows app uses MeshJS Transaction `2.0.1` with current Preprod parameters. CIP-30 UTxOs are matched against Blockfrost Preprod. The first version uses one supported funding address per payment, returns change to that address and keeps all unrelated assets. The final review shows the receiving address, exact quantity, ADA accompanying native assets, and fees. Wallet inputs and output conservation are checked again before signing. Outputs use ordinary payment keys and the size and fee limits of this flow.
- ADA uses integer lovelace and native assets use the complete policy ID and asset-name bytes. Entry and persistence keep exact raw native units. A matching testnet registry entry can add a decimal display in the review. Metadata does not affect ledger quantities.
- The server stores the expected body hash when it builds the unsigned transaction. The browser wallet signs and submits. The server checks the witness against the expected payment key and moves the intent to `submission_uncertain` before wallet submission. Repeated approval is rejected after this transition. The wallet-reported hash must equal the expected hash.
- Blockfrost Preprod must independently return the bound transaction, qualifying inputs and outputs, and a matching canonical block before Kalki records inclusion. Confirmation depth defaults to three inclusive blocks. Receipt output allocation is unique across intents. A recheck that loses canonical inclusion removes the confirmed contribution while retaining the original record for reconciliation. Confirmation depth reduces rollback risk.
- An open dialog polls up to eight times. The sender can reopen the stored payment in Wallet to recheck its original hash, including after reload. An uncertain submission does not trigger a replacement transaction. Expiry before wallet submission closes the intent. After submission, the service uses chain evidence and the transaction validity interval. There is no reconciliation worker.

## Configuration

Set `CARDANO_NETWORK=preprod`, `CARDANO_PROVIDER=blockfrost`, a server-side `BLOCKFROST_PROJECT_ID`, and optionally `CARDANO_CONFIRMATIONS` in `web/.env.local`. Apply the additive `0004_cardano_social_payments.sql` through the direct Neon connection. The application uses its pooled Neon connection. Credentials are optional for the social app and the independent verification API accepts only scoped requests.

Blockfrost Preprod is scheduled to close December 30, 2026. A replacement `ChainProvider` needs compatible Preprod UTxO, parameter, transaction and canonical-block evidence before live use. [Blockfrost announcement](https://blog.blockfrost.io/blockfrost-is-shutting-down/)
