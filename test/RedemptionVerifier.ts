import { readFile } from "node:fs/promises";
import { expect } from "chai";
import type { Signer } from "ethers";
import { network } from "hardhat";

const { ethers } = await network.create();
const ruleText = await readFile(new URL("../rules/v1.txt", import.meta.url), "utf8");
const ruleHash = ethers.id(ruleText.replace(/\r\n?/g, "\n"));
const executionHash = ethers.id("Simulated full-fill report for RFQ-001");
const batch = {
  batchId: ethers.id("RFQ-001"),
  basketHash: ethers.id("RFQ-001 signed securities and quantities"),
  referenceCents: 100_000_000n,
  stockBeforeCents: 600_000_000n,
  bondBeforeCents: 400_000_000n,
  stockSoldCents: 78_000_000n,
  bondSoldCents: 22_000_000n,
};
const amountA = 99_812_000n;
const amountB = 99_790_000n;

const batchTuple = "tuple(bytes32 batchId,bytes32 basketHash,uint256 referenceCents,uint256 stockBeforeCents,uint256 bondBeforeCents,uint256 stockSoldCents,uint256 bondSoldCents)";
function hashBatch(value: typeof batch) {
  return ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode([batchTuple], [value]));
}

const quoteTypes = {
  DealerQuote: [
    { name: "batchHash", type: "bytes32" },
    { name: "ruleHash", type: "bytes32" },
    { name: "netCents", type: "uint256" },
    { name: "validUntil", type: "uint256" },
  ],
};
const confirmationTypes = {
  CustodyConfirmation: [
    { name: "batchHash", type: "bytes32" },
    { name: "ruleHash", type: "bytes32" },
    { name: "dealer", type: "address" },
    { name: "executionHash", type: "bytes32" },
    { name: "netCents", type: "uint256" },
    { name: "fullySettled", type: "bool" },
  ],
};

async function fixture() {
  const [platform, dealerA, dealerB, custodian] = await ethers.getSigners();
  const verifier = await ethers.deployContract("RedemptionVerifier",
    [dealerA.address, dealerB.address, custodian.address, ruleHash], platform);
  await verifier.waitForDeployment();
  const domain = {
    name: "RedemptionVerifier",
    version: "1",
    chainId: (await ethers.provider.getNetwork()).chainId,
    verifyingContract: await verifier.getAddress(),
  };
  const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);

  async function signedQuotes(
    value = batch, firstAmount = amountA, secondAmount = amountB, validUntil = now + 3600n,
  ) {
    const quoteA = { netCents: firstAmount, validUntil };
    const quoteB = { netCents: secondAmount, validUntil };
    const binding = { batchHash: hashBatch(value), ruleHash };
    const sigA = await dealerA.signTypedData(domain, quoteTypes, { ...binding, ...quoteA });
    const sigB = await dealerB.signTypedData(domain, quoteTypes, { ...binding, ...quoteB });
    return [value, quoteA, sigA, quoteB, sigB] as const;
  }

  async function signedConfirmation(netCents = amountA, fullySettled = true, signer: Signer = custodian) {
    const confirmation = {
      batchHash: hashBatch(batch), ruleHash, dealer: dealerA.address, executionHash, netCents, fullySettled,
    };
    const signature = await signer.signTypedData(domain, confirmationTypes, confirmation);
    return [batch.batchId, executionHash, netCents, fullySettled, signature] as const;
  }
  return { verifier, dealerA, dealerB, now, signedQuotes, signedConfirmation };
}

describe("RedemptionVerifier", function () {
  it("selects the better dealer and verifies the single redeemer's payable in two transactions", async function () {
    const { verifier, dealerA, signedQuotes, signedConfirmation } = await fixture();
    const selection = await (await verifier.verifyQuotes(...await signedQuotes())).wait();
    const selected = await verifier.batches(batch.batchId);
    expect(selected.status).to.equal(1n);
    expect(selected.dealer).to.equal(dealerA.address);
    expect(selected.quoteCents).to.equal(amountA);
    expect(selected.quoteCents - amountB).to.equal(22_000n);

    const settlement = await (await verifier.verifyPayable(...await signedConfirmation())).wait();
    const verified = await verifier.batches(batch.batchId);
    expect(settlement.hash).not.to.equal(selection.hash);
    expect(verified.status).to.equal(2n);
    expect(verified.referenceCents).to.equal(batch.referenceCents);
    expect(verified.executionHash).to.equal(executionHash);
    expect(verified.payableCents).to.equal(99_812_000n);
    expect(verified.referenceCents - verified.payableCents).to.equal(188_000n);
    const remainingStock = batch.stockBeforeCents - batch.stockSoldCents;
    const remainingBonds = batch.bondBeforeCents - batch.bondSoldCents;
    expect(remainingStock * 100n).to.equal((remainingStock + remainingBonds) * 58n);
  });

  it("selects B when B quotes more", async function () {
    const { verifier, dealerB, signedQuotes } = await fixture();
    await verifier.verifyQuotes(...await signedQuotes(batch, amountB, amountA));
    expect((await verifier.batches(batch.batchId)).dealer).to.equal(dealerB.address);
  });

  it("selects A when the two signed quotes are equal", async function () {
    const { verifier, dealerA, signedQuotes } = await fixture();
    await verifier.verifyQuotes(...await signedQuotes(batch, amountA, amountA));
    expect((await verifier.batches(batch.batchId)).dealer).to.equal(dealerA.address);
  });

  it("rejects expired quotes without creating a batch", async function () {
    const { verifier, now, signedQuotes } = await fixture();
    const quotes = await signedQuotes(batch, amountA, amountB, now - 1n);
    await expect(verifier.verifyQuotes(...quotes)).to.be.revertedWithCustomError(verifier, "ExpiredQuote");
    expect((await verifier.batches(batch.batchId)).status).to.equal(0n);
  });

  it("requires both dealers to sign the submitted basket and their own amounts", async function () {
    const { verifier, signedQuotes } = await fixture();
    const [value, quoteA, sigA, quoteB, sigB] = await signedQuotes();
    const otherBasket = { ...value, basketHash: ethers.id("different securities and quantities") };
    await expect(verifier.verifyQuotes(otherBasket, quoteA, sigA, quoteB, sigB))
      .to.be.revertedWithCustomError(verifier, "InvalidSigner");
    await expect(verifier.verifyQuotes(value, quoteA, sigA, quoteB, "0x"))
      .to.be.revertedWithCustomError(verifier, "ECDSAInvalidSignatureLength");
    await expect(verifier.verifyQuotes(value, quoteA, sigA, { ...quoteB, netCents: amountA }, sigB))
      .to.be.revertedWithCustomError(verifier, "InvalidSigner");
    expect((await verifier.batches(batch.batchId)).status).to.equal(0n);
  });

  it("rejects the all-stock sale because it would leave equity below 58 percent", async function () {
    const { verifier, signedQuotes } = await fixture();
    const sale = { ...batch, stockSoldCents: batch.referenceCents, bondSoldCents: 0n };
    await expect(verifier.verifyQuotes(...await signedQuotes(sale)))
      .to.be.revertedWithCustomError(verifier, "AllocationOutOfRange");
  });

  it("accepts signatures only for the named deployment and submissions only from the platform", async function () {
    const { verifier, dealerA, signedQuotes, signedConfirmation } = await fixture();
    const second = await fixture();
    const quotes = await signedQuotes();
    await expect(second.verifier.verifyQuotes(...quotes)).to.be.revertedWithCustomError(second.verifier, "InvalidSigner");
    await expect(verifier.connect(dealerA).getFunction("verifyQuotes")(...quotes))
      .to.be.revertedWithCustomError(verifier, "PlatformOnly");
    await verifier.verifyQuotes(...quotes);
    await expect(verifier.connect(dealerA).getFunction("verifyPayable")(...await signedConfirmation()))
      .to.be.revertedWithCustomError(verifier, "PlatformOnly");
    expect((await verifier.batches(batch.batchId)).status).to.equal(1n);
  });

  it("requires a matching full settlement signed by the custodian and permits a corrected confirmation", async function () {
    const { verifier, dealerA, signedQuotes, signedConfirmation } = await fixture();
    await verifier.verifyQuotes(...await signedQuotes());
    await expect(verifier.verifyPayable(...await signedConfirmation(amountA, true, dealerA)))
      .to.be.revertedWithCustomError(verifier, "InvalidSigner");
    await expect(verifier.verifyPayable(...await signedConfirmation(amountA, false)))
      .to.be.revertedWithCustomError(verifier, "SettlementMismatch");
    await expect(verifier.verifyPayable(...await signedConfirmation(amountA - 1n)))
      .to.be.revertedWithCustomError(verifier, "SettlementMismatch");
    const pending = await verifier.batches(batch.batchId);
    expect(pending.status).to.equal(1n);
    expect(pending.payableCents).to.equal(0n);
    await verifier.verifyPayable(...await signedConfirmation());
    expect((await verifier.batches(batch.batchId)).status).to.equal(2n);
  });

  it("requires selection before settlement and allows each transition only once", async function () {
    const { verifier, signedQuotes, signedConfirmation } = await fixture();
    const quotes = await signedQuotes();
    const confirmation = await signedConfirmation();
    await expect(verifier.verifyPayable(...confirmation)).to.be.revertedWithCustomError(verifier, "InvalidState");
    await verifier.verifyQuotes(...quotes);
    await expect(verifier.verifyQuotes(...quotes)).to.be.revertedWithCustomError(verifier, "InvalidState");
    await verifier.verifyPayable(...confirmation);
    await expect(verifier.verifyPayable(...confirmation)).to.be.revertedWithCustomError(verifier, "InvalidState");
  });
});
