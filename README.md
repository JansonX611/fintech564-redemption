# Fund redemption verification

This FINTECH 564 prototype lets an investor check how a fund selected a dealer quote and how much became payable after settlement. Dealers sign quotes for the same sale basket. The custodian signs the confirmed net proceeds. The platform pays Sepolia gas to submit both verification transactions.

## Published example

Batch 001 starts from a $1,000,000 redemption reference. The simulated fund sells $780,000 of stock and $220,000 of bonds, leaving 58% in equity at the original reference prices. Dealer A quotes $998,120, $220 above Dealer B. The custodian confirms proceeds of $998,120. The single investor's verified payable is $998,120, leaving a $1,880 difference from the reference value. Actual bank payment requires a separate off-chain receipt.

| Evidence | Ethereum Sepolia |
| --- | --- |
| Contract | [RedemptionVerifier](https://sepolia.etherscan.io/address/0x0A95765FCd8Ad545950Bd7387164339C3ddb1087) |
| Deployment | [Creation transaction](https://sepolia.etherscan.io/tx/0x2744c9996ac7fd74801fd15f93201ac5409ee33bad0f7667c68bc6108d4613b4) |
| Dealer quote selection | [Quote verification transaction](https://sepolia.etherscan.io/tx/0xca6f994f4f0f0cfe5014d2e4fb0f87a5447f9a6dcdac85ace158136b96607648) |
| Custodian confirmation and payable | [Payable verification transaction](https://sepolia.etherscan.io/tx/0x272b59048c9e5a4f55a3f9e47c7615031aa85d6c461d9b5148f27a688b9f39f4) |

## Website

The homepage displays the published example and offers a read-only check against Sepolia. Enter a quote transaction and, when available, the matching payable transaction to check another batch from this contract. A public RPC endpoint must be reachable for a live check. The explorer links provide an alternative way to inspect the evidence.

The **Operator workspace** at `/operator/` supports new batches, dealer quotes in USD, custody confirmation, and platform submission. Each role uses MetaMask. Drafts and signatures are stored in the current browser and website origin. A new origin has its own draft list. Completed transactions remain on Sepolia, and their receipt links can be inspected from the homepage.

## Build and publish

Run `node scripts/build-site.mjs` in the repository root to assemble the static website in `dist/`. The assets include the pinned ethers 6.17.0 browser distribution and its notices. Website builds require only Node.js.

Import this repository in Vercel, keep the root directory at the repository root, and select **Deploy**. The included `vercel.json` sets the build command and output directory. The site uses public Sepolia RPC endpoints and requires no environment variables or wallet keys on Vercel. Open the deployed homepage in a signed-out browser to check its accessibility before sharing the URL.

## Contract and local operator

The contract, signed data types, and economic rules live in `contracts/RedemptionVerifier.sol` and `rules/v1.txt`. Run `corepack yarn install --immutable` followed by `corepack yarn test` for local contract tests. Run `node operator/serve.cjs` to open the existing local operator workflow on port 8564. The website uses the Sepolia contract linked above.
