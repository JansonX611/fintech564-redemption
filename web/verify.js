/* global ethers */
(() => {
  "use strict";
  const chain = 11155111;
  const address = "0x0A95765FCd8Ad545950Bd7387164339C3ddb1087";
  const platform = "0x840449730c1A9F5a66C4532FCFF91438A82f54Df";
  const dealerA = "0x1Fbb8E9ddF7F3B416E71BD5f48b93dC356E51c7a";
  const dealerB = "0x6ec1ab4F6e17395D881e51Bb75BeB7f1C927c9c5";
  const custodian = "0x91B35e863F7cCEdC14866a1B8Be788Ec46ADa86C";
  const delegationManager = "0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3";
  const delegationInterface = new ethers.Interface([
    "function redeemDelegations(bytes[] permissionContexts,bytes32[] modes,bytes[] executionData)",
  ]);
  const ruleHash = "0x3e2637c6c33bb417999228573ac914d168fbe987cff420be7c20a5ecd5bb5e75";
  const sampleQuote = "0xca6f994f4f0f0cfe5014d2e4fb0f87a5447f9a6dcdac85ace158136b96607648";
  const samplePayable = "0x272b59048c9e5a4f55a3f9e47c7615031aa85d6c461d9b5148f27a688b9f39f4";
  const endpoints = ["https://ethereum-sepolia-rpc.publicnode.com", "https://sepolia.gateway.tenderly.co"];
  const batchType = "tuple(bytes32 batchId,bytes32 basketHash,uint256 referenceCents,uint256 stockBeforeCents,uint256 bondBeforeCents,uint256 stockSoldCents,uint256 bondSoldCents)";
  const quoteType = "tuple(uint256 netCents,uint256 validUntil)";
  const iface = new ethers.Interface([
    "function verifyQuotes(" + batchType + "," + quoteType + ",bytes," + quoteType + ",bytes)",
    "function verifyPayable(bytes32,bytes32,uint256,bool,bytes)",
    "function batches(bytes32) view returns (bytes32 batchHash,address dealer,uint256 referenceCents,uint256 quoteCents,uint256 payableCents,bytes32 executionHash,uint8 status)",
    "function ruleHash() view returns (bytes32)",
    "event QuotesVerified(bytes32 indexed batchId,bytes32 batchHash,address indexed dealer,uint256 quoteACents,uint256 quoteBCents)",
    "event PayableVerified(bytes32 indexed batchId,bytes32 indexed executionHash,uint256 referenceCents,uint256 payableCents)",
  ]);
  const domain = { name: "RedemptionVerifier", version: "1", chainId: chain, verifyingContract: address };
  const fields = pairs => pairs.map(([name, type]) => ({ name, type }));
  const quoteTypes = { DealerQuote: fields([["batchHash","bytes32"], ["ruleHash","bytes32"], ["netCents","uint256"], ["validUntil","uint256"]]) };
  const custodyTypes = { CustodyConfirmation: fields([["batchHash","bytes32"], ["ruleHash","bytes32"], ["dealer","address"], ["executionHash","bytes32"], ["netCents","uint256"], ["fullySettled","bool"]]) };
  const el = id => document.getElementById(id);
  const result = el("result");
  const published = result.cloneNode(true);
  let generation = 0;
  let requestId = 0;

  function transactionHash(value) {
    const text = value.trim();
    const match = /^(?:https:\/\/sepolia\.etherscan\.io\/tx\/)?(0x[\da-f]{64})(?:\/?(?:[?#].*)?)?$/i.exec(text);
    if (!match) throw new Error("Enter a 66-character transaction hash or a Sepolia Etherscan transaction URL.");
    return match[1].toLowerCase();
  }
  function assertEvidence(condition, message) {
    if (!condition) throw new Error(message);
  }
  function sameAddress(value, expected) {
    return typeof value === "string" && typeof expected === "string" && value.toLowerCase() === expected.toLowerCase();
  }
  function verifierCalldata(tx) {
    if (sameAddress(tx.to, address)) return tx.input;
    assertEvidence(sameAddress(tx.to, delegationManager),
      "The platform transaction targets neither the verifier nor its supported MetaMask delegation manager.");
    const envelope = delegationInterface.parseTransaction({ data: tx.input });
    assertEvidence(envelope?.name === "redeemDelegations", "The delegation manager transaction does not redeem a delegation.");
    const [contexts, modes, executions] = envelope.args;
    assertEvidence(contexts.length === 1 && modes.length === 1 && executions.length === 1 && modes[0] === ethers.ZeroHash,
      "The delegation manager transaction must contain one standard single-call execution.");
    // Single-call execution data packs the 20-byte destination, 32-byte ETH value, then the verifier calldata.
    const execution = executions[0];
    assertEvidence(ethers.dataLength(execution) >= 56 && sameAddress(ethers.dataSlice(execution, 0, 20), address) &&
      ethers.dataSlice(execution, 20, 52) === ethers.ZeroHash,
      "The delegated call must target the published verifier with zero ETH value.");
    return ethers.dataSlice(execution, 52);
  }
  class RpcUnavailable extends Error {}
  async function rpc(url, method, params, signal) {
    let response;
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++requestId, method, params }), signal });
      if (!r.ok) throw new Error();
      response = await r.json();
    } catch { throw new RpcUnavailable("Public Sepolia RPC is unavailable. Try again or open the Etherscan evidence."); }
    if (response.error || !Object.hasOwn(response, "result")) throw new RpcUnavailable("The public RPC could not return this Sepolia record. Try again or inspect the explorer links.");
    return response.result;
  }
  async function getEvidence(request, hash, methodName, eventName) {
    const [receipt, tx] = await Promise.all([request("eth_getTransactionReceipt", [hash]), request("eth_getTransactionByHash", [hash])]);
    if (!receipt || !tx) throw new RpcUnavailable("A Sepolia transaction could not be found or is still pending. Check the hash and try again.");
    assertEvidence(receipt.status === "0x1" && receipt.transactionHash?.toLowerCase() === hash &&
      tx.hash?.toLowerCase() === hash && tx.blockHash === receipt.blockHash &&
      sameAddress(receipt.to, tx.to) &&
      sameAddress(receipt.from, platform) && sameAddress(tx.from, platform),
      "This transaction is not a successful submission from the platform to the published contract.");
    const call = iface.parseTransaction({ data: verifierCalldata(tx) });
    assertEvidence(call?.name === methodName, "This transaction calls the wrong verification method. Check the order of the two hashes.");
    const topic = iface.getEvent(eventName).topicHash;
    const logs = receipt.logs.filter(log => !log.removed && sameAddress(log.address, address) && log.topics[0] === topic);
    assertEvidence(logs.length === 1, "The receipt does not contain the expected contract event.");
    return { receipt, args: call.args, event: iface.parseLog(logs[0]).args };
  }
  async function checkWith(url, quoteHash, payableHash, signal) {
    const request = (method, params) => rpc(url, method, params, signal);
    const [chainId, quote, payable] = await Promise.all([
      request("eth_chainId", []),
      getEvidence(request, quoteHash, "verifyQuotes", "QuotesVerified"),
      payableHash ? getEvidence(request, payableHash, "verifyPayable", "PayableVerified") : null,
    ]);
    if (BigInt(chainId) !== BigInt(chain)) throw new RpcUnavailable("The RPC endpoint is not on Ethereum Sepolia.");
    const [batch, a, sigA, b, sigB] = quote.args;
    const hash = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode([batchType], [batch]));
    const aWins = a.netCents >= b.netCents;
    const dealer = aWins ? dealerA : dealerB;
    const winningAmount = aWins ? a.netCents : b.netCents;
    const event = quote.event;
    assertEvidence(event.batchId === batch.batchId && event.batchHash === hash && event.quoteACents === a.netCents &&
      event.quoteBCents === b.netCents && event.dealer === dealer, "The selection event does not match the submitted basket or quotes.");
    for (const [bid, signature, expected] of [[a, sigA, dealerA], [b, sigB, dealerB]]) {
      const signed = { batchHash: hash, ruleHash, netCents: bid.netCents, validUntil: bid.validUntil };
      assertEvidence(ethers.verifyTypedData(domain, quoteTypes, signed, signature) === expected, "A quote signature does not match its registered dealer.");
    }
    if (payable) {
      const [id, executionHash, netCents, fullySettled, signature] = payable.args;
      const pe = payable.event;
      assertEvidence(id === batch.batchId && pe.batchId === id && pe.executionHash === executionHash &&
        fullySettled && netCents === winningAmount && pe.payableCents === netCents && pe.referenceCents === batch.referenceCents,
        "The payable receipt does not confirm this quote batch and its winning amount.");
      const signed = { batchHash: hash, ruleHash, dealer, executionHash, netCents, fullySettled };
      assertEvidence(ethers.verifyTypedData(domain, custodyTypes, signed, signature) === custodian, "The settlement signature does not match the registered custodian.");
    }
    const block = (payable || quote).receipt.blockNumber;
    async function read(name, args) {
      const raw = await request("eth_call", [{ to: address, data: iface.encodeFunctionData(name, args) }, block]);
      if (typeof raw !== "string" || raw === "0x") throw new RpcUnavailable("The RPC could not read the contract at the receipt block.");
      return iface.decodeFunctionResult(name, raw);
    }
    const [record, rules] = await Promise.all([read("batches", [batch.batchId]), read("ruleHash", [])]);
    assertEvidence(rules[0] === ruleHash && record.status >= 1n && record.batchHash === hash && record.dealer === dealer &&
      record.referenceCents === batch.referenceCents && record.quoteCents === winningAmount,
      "The stored batch or rule digest does not match the quote receipt.");
    if (payable) assertEvidence(record.status === 2n && record.executionHash === payable.event.executionHash &&
      record.payableCents === winningAmount, "The stored payable does not match the settlement receipt.");
    return { batch, a: a.netCents, b: b.netCents, aWins, payable: payable ? winningAmount : null, block: BigInt(block) };
  }
  function money(cents) {
    const abs = cents < 0n ? -cents : cents;
    return (cents < 0n ? "-$" : "$") + (abs / 100n).toLocaleString("en-US") + "." + String(abs % 100n).padStart(2, "0");
  }
  function paint(data, quoteHash, payableHash) {
    const { batch, a, b, aWins, payable } = data;
    const stock = batch.stockBeforeCents - batch.stockSoldCents;
    const total = stock + batch.bondBeforeCents - batch.bondSoldCents;
    const pct = (stock * 10000n + total / 2n) / total;
    const values = {
      batch: quoteHash === sampleQuote ? "Redemption batch 001" : "Batch " + batch.batchId.slice(0, 10) + "…" + batch.batchId.slice(-6),
      stage: payable === null ? "Quote receipt verified" : "Payable verified",
      reference: money(batch.referenceCents), a: money(a), b: money(b), winner: aWins ? "Dealer A" : "Dealer B",
      edge: money(aWins ? a - b : b - a), payable: payable === null ? "Not checked" : money(payable),
      spread: payable === null ? "Not checked" : money(batch.referenceCents - payable),
      equity: (pct / 100n) + "." + String(pct % 100n).padStart(2, "0") + "%",
      stock: money(batch.stockSoldCents), bond: money(batch.bondSoldCents),
    };
    for (const [key, text] of Object.entries(values)) el("result-" + key).textContent = text;
    el("result-batch").title = batch.batchId;
    el("evidence-label").textContent = "Live Sepolia check";
    for (const [key, hash] of [["quote", quoteHash], ["payable", payableHash]]) {
      const link = el("result-" + key + "-link");
      if (hash) link.href = "https://sepolia.etherscan.io/tx/" + hash;
      else link.removeAttribute("href");
      link.hidden = !hash;
    }
    result.hidden = false;
  }
  function status(message, tone) {
    const node = el("verification-status");
    node.textContent = message;
    node.dataset.tone = tone;
  }
  function maybeShowPublished() {
    try {
      if (transactionHash(el("quote-hash").value) === sampleQuote && transactionHash(el("payable-hash").value) === samplePayable) {
        result.replaceChildren(...Array.from(published.childNodes, node => node.cloneNode(true)));
        result.hidden = false;
        return;
      }
    } catch { /* Incomplete or new input belongs to a separate check. */ }
    result.hidden = true;
  }
  el("verify-form").addEventListener("input", () => {
    generation++;
    el("verify").disabled = false;
    maybeShowPublished();
    status("Select Verify to check the entered receipts.", "idle");
  });
  el("verify-form").addEventListener("submit", async event => {
    event.preventDefault();
    const current = ++generation;
    maybeShowPublished();
    el("verify").disabled = true;
    try {
      const quoteHash = transactionHash(el("quote-hash").value);
      const payableHash = el("payable-hash").value.trim() ? transactionHash(el("payable-hash").value) : null;
      assertEvidence(quoteHash !== payableHash, "The quote and payable must be two different transactions.");
      status("Checking Sepolia receipts, signatures and the batch record…", "loading");
      for (const endpoint of endpoints) {
        if (current !== generation) return;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);
        try {
          const data = await checkWith(endpoint, quoteHash, payableHash, controller.signal);
          if (current !== generation) return;
          paint(data, quoteHash, payableHash);
          status("Live check completed against Sepolia block " + data.block.toLocaleString("en-US") + ".", "success");
          return;
        } catch (error) {
          if (!(error instanceof RpcUnavailable) || endpoint === endpoints.at(-1)) throw error;
        } finally { clearTimeout(timeout); controller.abort(); }
      }
    } catch (error) {
      if (current === generation) status(error.shortMessage || error.message, "error");
    } finally {
      if (current === generation) el("verify").disabled = false;
    }
  });
})();
