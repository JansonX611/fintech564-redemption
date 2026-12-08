/* global ethers */
(() => {
  "use strict";

  const chainId = 11155111;
  const contractAddress = "0x0A95765FCd8Ad545950Bd7387164339C3ddb1087";
  const ruleHash = "0x3e2637c6c33bb417999228573ac914d168fbe987cff420be7c20a5ecd5bb5e75";
  const roles = {
    platform: "0x840449730c1A9F5a66C4532FCFF91438A82f54Df",
    dealerA: "0x1Fbb8E9ddF7F3B416E71BD5f48b93dC356E51c7a",
    dealerB: "0x6ec1ab4F6e17395D881e51Bb75BeB7f1C927c9c5",
    custodian: "0x91B35e863F7cCEdC14866a1B8Be788Ec46ADa86C",
  };
  const labels = { platform: "Platform", dealerA: "DealerA", dealerB: "DealerB", custodian: "Custodian" };
  const batches = window.RedemptionBatches;
  const legacyAmounts = { dealerA: "998120.00", dealerB: "997900.00", custodian: "998120.00" };
  const legacyTransactions = {
    quoteTx: "0xca6f994f4f0f0cfe5014d2e4fb0f87a5447f9a6dcdac85ace158136b96607648",
    payableTx: "0x272b59048c9e5a4f55a3f9e47c7615031aa85d6c461d9b5148f27a688b9f39f4",
  };
  const batchTuple = "tuple(bytes32 batchId,bytes32 basketHash,uint256 referenceCents,uint256 stockBeforeCents,uint256 bondBeforeCents,uint256 stockSoldCents,uint256 bondSoldCents)";
  const quoteTuple = "tuple(uint256 netCents,uint256 validUntil)";
  const domain = { name: "RedemptionVerifier", version: "1", chainId, verifyingContract: contractAddress };
  const fields = entries => entries.map(([name, type]) => ({ name, type }));
  const quoteTypes = { DealerQuote: fields([
    ["batchHash", "bytes32"], ["ruleHash", "bytes32"], ["netCents", "uint256"], ["validUntil", "uint256"],
  ]) };
  const custodyTypes = { CustodyConfirmation: fields([
    ["batchHash", "bytes32"], ["ruleHash", "bytes32"], ["dealer", "address"],
    ["executionHash", "bytes32"], ["netCents", "uint256"], ["fullySettled", "bool"],
  ]) };
  const abi = [
    ...Object.keys(roles).map(role => "function " + role + "() view returns (address)"),
    "function ruleHash() view returns (bytes32)",
    "function batches(bytes32) view returns (bytes32 batchHash,address dealer,uint256 referenceCents,uint256 quoteCents,uint256 payableCents,bytes32 executionHash,uint8 status)",
    "function verifyQuotes(" + batchTuple + "," + quoteTuple + ",bytes," + quoteTuple + ",bytes)",
    "function verifyPayable(bytes32,bytes32,uint256,bool,bytes)",
    "event QuotesVerified(bytes32 indexed batchId, bytes32 batchHash, address indexed dealer, uint256 quoteACents, uint256 quoteBCents)",
    "event PayableVerified(bytes32 indexed batchId, bytes32 indexed executionHash, uint256 referenceCents, uint256 payableCents)",
  ];
  const prefix = "fintech564:" + chainId + ":" + contractAddress + ":";
  const selectedKey = prefix + "selected-batch";
  const inputIds = { dealerA: "quote-a", dealerB: "quote-b", custodian: "received-net" };
  const element = id => document.getElementById(id);
  let profile, batch, batchHash, namespace;
  let wallet, announcedWallet, provider, verifier, activeAccount, snapshot;
  let busy = false, refreshRequested = false, timer = 0;

  function selectProfile(value) {
    profile = value;
    batch = batches.batchFor(value);
    batchHash = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode([batchTuple], [batch]));
    namespace = prefix + batch.batchId + ":";
    snapshot = null;
    localStorage.setItem(selectedKey, value.rfq);
    element("batch-form").hidden = true;
    refreshPicker();
  }
  function refreshPicker() {
    const picker = element("batch-picker");
    picker.replaceChildren(...batches.list().map(item => new Option(item.label, item.rfq)));
    picker.value = profile.rfq;
  }
  function isLegacy() { return profile.rfq === batches.legacy.rfq; }
  function read(key) {
    try { return JSON.parse(localStorage.getItem(namespace + key)); }
    catch { return null; }
  }
  function save(key, data) {
    if (data == null) localStorage.removeItem(namespace + key);
    else localStorage.setItem(namespace + key, JSON.stringify(data));
  }
  function notify(text, tone = "info") {
    element("message").textContent = text;
    element("message").dataset.tone = tone;
  }
  function draft(role) {
    return isLegacy() ? legacyAmounts[role] : read("draft:" + role) ?? "";
  }
  function amount(role) {
    try {
      const cents = batches.usdToCents(draft(role));
      return cents > 0n ? cents : null;
    } catch { return null; }
  }
  function decimal(cents) {
    return (cents / 100n).toString() + "." + (cents % 100n).toString().padStart(2, "0");
  }
  function quoteData(netCents, validUntil) {
    return { batchHash, ruleHash, netCents, validUntil };
  }
  function custodyData(netCents) {
    return {
      batchHash, ruleHash, dealer: snapshot.record.dealer,
      executionHash: batches.executionHash(profile.rfq, snapshot.winner, netCents),
      netCents, fullySettled: true,
    };
  }
  function signatureMatches(role, types, data, signature) {
    try { return ethers.verifyTypedData(domain, types, data, signature) === roles[role]; }
    catch { return false; }
  }
  // Keep one minute of validity for the platform to relay both signatures.
  function validQuote(role) {
    const item = read(role);
    if (!snapshot || !Number.isSafeInteger(item?.validUntil) || item.validUntil <= snapshot.timestamp + 60) return null;
    const cents = amount(role);
    if (cents === null || (item.netCents ?? (isLegacy() ? cents.toString() : null)) !== cents.toString()) return null;
    return signatureMatches(role, quoteTypes, quoteData(cents, item.validUntil), item.signature) ? item : null;
  }
  function validCustody() {
    if (snapshot?.status !== 1 || amount("custodian") !== snapshot.record.quoteCents) return null;
    const item = read("custodian");
    const sig = typeof item === "string" && isLegacy() ? item : item?.signature;
    return signatureMatches("custodian", custodyTypes, custodyData(snapshot.record.quoteCents), sig) ? sig : null;
  }
  function recordedHash(key, minStage) {
    const hash = read(key);
    if (typeof hash === "string" && ethers.isHexString(hash, 32)) return hash;
    return isLegacy() && snapshot?.status >= minStage ? legacyTransactions[key] : null;
  }
  function renderLink(id, key, minStage) {
    const link = element(id), value = recordedHash(key, minStage);
    const present = typeof value === "string" && ethers.isHexString(value, 32);
    link.hidden = !present;
    if (present) link.href = "https://sepolia.etherscan.io/tx/" + value;
    else link.removeAttribute("href");
  }
  function renderAmounts(stage, role, quotePending, payablePending) {
    const lockedQuotes = snapshot?.confirmedQuotes || {};
    for (const [name, id] of Object.entries(inputIds)) {
      const custody = name === "custodian";
      const confirmed = custody ? (stage === 2 ? snapshot.record.payableCents : null)
        : lockedQuotes[name] ?? (stage >= 1 && name === snapshot.winner ? snapshot.record.quoteCents : null);
      const text = confirmed != null ? decimal(confirmed) : !custody && stage >= 1 ? "" : draft(name);
      const field = element(id);
      if (field.value !== text) field.value = text;
      field.disabled = isLegacy() || busy || name !== role ||
        (custody ? stage !== 1 || payablePending : stage !== 0 || quotePending);
    }
    const a = stage >= 1 ? lockedQuotes.dealerA : amount("dealerA");
    const b = stage >= 1 ? lockedQuotes.dealerB : amount("dealerB");
    element("bid-difference").textContent = a != null && b != null
      ? batches.formatMoney(a > b ? a - b : b - a) : "—";
    element("reference-spread").textContent = stage === 2
      ? batches.formatMoney(batch.referenceCents - snapshot.record.payableCents) : "—";
  }
  function render() {
    const stage = snapshot?.status, a = validQuote("dealerA"), b = validQuote("dealerB"), custody = validCustody();
    const role = Object.keys(roles).find(name => roles[name] === activeAccount);
    const quotePending = stage === 0 && !!read("quoteTx"), payablePending = stage === 1 && !!read("payableTx");
    element("batch-heading").textContent = profile.label;
    element("batch-id").textContent = batch.batchId;
    element("reference-value").textContent = batches.formatMoney(batch.referenceCents);
    element("stock-sold-value").textContent = batches.formatMoney(batch.stockSoldCents);
    element("bond-sold-value").textContent = batches.formatMoney(batch.bondSoldCents);
    element("remaining-equity").textContent = batches.equityPercent(batch);
    element("account").textContent = activeAccount ? (labels[role] || "Other account") + " · " + activeAccount : "Not connected";
    let status = "Awaiting Sepolia status";
    if (stage === 0) status = quotePending ? "Waiting for quote confirmation" : "Awaiting quote verification";
    if (stage === 1) status = payablePending ? "Waiting for payable confirmation" :
      "Quote verified · " + labels[snapshot.winner] + " · " + batches.formatMoney(snapshot.record.quoteCents);
    if (stage === 2) status = "Payable verified · " + labels[snapshot.winner] + " · " + batches.formatMoney(snapshot.record.payableCents);
    element("stage").textContent = status;

    for (const [id, dealer, signed] of [["status-a", "dealerA", a], ["status-b", "dealerB", b]]) {
      const unavailable = stage >= 1 && !snapshot.confirmedQuotes && dealer !== snapshot.winner;
      element(id).textContent = unavailable ? "Included on chain; quote amount unavailable" :
        stage >= 1 ? "Verified on chain" : signed ? "Signed" : "Awaiting signature";
    }
    const received = amount("custodian");
    let custodyStatus = "Awaiting quote selection";
    if (stage === 1) {
      custodyStatus = custody ? "Signed" : "Confirmed proceeds must equal " + batches.formatMoney(snapshot.record.quoteCents);
      if (received !== null && received !== snapshot.record.quoteCents) custodyStatus = "Amount mismatch. Reconcile against " + batches.formatMoney(snapshot.record.quoteCents) + ".";
    }
    element("status-custody").textContent = stage === 2 ? "Verified on chain" : custodyStatus;
    element("batch-picker").disabled = busy;
    element("new-batch").disabled = busy;
    element("create-batch").disabled = busy;
    element("cancel-batch").disabled = busy;
    element("connect").disabled = busy;
    element("connect").textContent = provider && activeAccount ? "Choose account" : "Connect MetaMask";
    element("refresh").disabled = busy || !provider;
    element("sign-a").disabled = busy || stage !== 0 || quotePending || !!a || role !== "dealerA" || amount("dealerA") === null;
    element("sign-b").disabled = busy || stage !== 0 || quotePending || !!b || role !== "dealerB" || amount("dealerB") === null;
    element("submit-quotes").disabled = busy || stage !== 0 || quotePending || !a || !b || role !== "platform";
    element("sign-custody").disabled = busy || stage !== 1 || payablePending || !!custody || role !== "custodian" || received !== snapshot?.record.quoteCents;
    element("submit-payable").disabled = busy || stage !== 1 || payablePending || !custody || role !== "platform";
    renderAmounts(stage, role, quotePending, payablePending);
    renderLink("quote-tx", "quoteTx", 1);
    renderLink("payable-tx", "payableTx", 2);
    clearTimeout(timer);
    if (provider && !busy && (quotePending || payablePending)) timer = setTimeout(requestRefresh, 10000);
  }
  function nextStep() {
    if (!snapshot) return "Connect MetaMask and select Ethereum Sepolia.";
    if (!activeAccount) return "Connect the MetaMask account for this step.";
    if (snapshot.status === 2) return "This batch is complete. The " + batches.formatMoney(snapshot.record.payableCents) + " payable has been verified on Sepolia.";
    if (snapshot.status === 0) {
      if (read("quoteTx")) return "Quote submission is awaiting confirmation. Check the transaction link or MetaMask activity.";
      for (const role of ["dealerA", "dealerB"]) {
        if (!validQuote(role)) return "Use " + labels[role] + " to enter and sign that dealer's positive USD quote.";
      }
      return "Both quotes are signed. Switch to Platform to submit the quotes.";
    }
    if (read("payableTx")) return "Payable submission is awaiting confirmation. Check the transaction link or MetaMask activity.";
    return validCustody() ? "Switch to Platform to submit the payable for verification."
      : labels[snapshot.winner] + " won at " + batches.formatMoney(snapshot.record.quoteCents) + ". Custodian can now confirm the net proceeds actually received.";
  }
  async function checkNetwork() {
    if (Number(await wallet.request({ method: "eth_chainId" })) !== chainId)
      throw new Error("Switch MetaMask to Ethereum Sepolia, then select Refresh.");
  }
  async function account() {
    const accounts = await wallet.request({ method: "eth_accounts" });
    return accounts[0] ? ethers.getAddress(accounts[0]) : null;
  }
  async function requireRole(role) {
    await checkNetwork();
    activeAccount = await account();
    if (activeAccount !== roles[role]) throw new Error("Switch to " + labels[role] + " in MetaMask and connect that account to this page.");
  }
  let quoteReceiptCache;
  async function confirmedQuotes(record) {
    const hash = recordedHash("quoteTx", 1);
    if (!hash) return null;
    if (quoteReceiptCache?.hash === hash && quoteReceiptCache.batchHash === record.batchHash) return quoteReceiptCache.quotes;
    let receipt;
    try { receipt = await provider.getTransactionReceipt(hash); }
    catch { return null; } // The stored winner and payable remain available independently of the event.
    if (receipt?.status !== 1 || receipt.to?.toLowerCase() !== contractAddress.toLowerCase()) return null;
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== contractAddress.toLowerCase()) continue;
      const event = verifier.interface.parseLog(log);
      if (event?.name !== "QuotesVerified" || event.args.batchId !== batch.batchId ||
          event.args.batchHash !== record.batchHash || event.args.dealer !== record.dealer) continue;
      const quotes = { dealerA: event.args.quoteACents, dealerB: event.args.quoteBCents };
      if (quotes[snapshot.winner] !== record.quoteCents) throw new Error("Quote event does not match the winning amount.");
      quoteReceiptCache = { hash, batchHash: record.batchHash, quotes };
      return quotes;
    }
    return null;
  }
  async function updateState() {
    snapshot = null;
    await checkNetwork();
    activeAccount = await account();
    const block = await provider.getBlock("latest");
    if (!block) throw new Error("Could not read a Sepolia block. Select Refresh to try again.");
    const at = { blockTag: block.number };
    const [registered, digest, record] = await Promise.all([
      Promise.all(Object.keys(roles).map(role => verifier[role](at))),
      verifier.ruleHash(at), verifier.batches(batch.batchId, at),
    ]);
    if (registered.some((address, i) => address !== Object.values(roles)[i]) || digest !== ruleHash)
      throw new Error("The registered roles or rule digest differ from this batch. Check the contract address.");
    const winner = ["dealerA", "dealerB"].find(role => roles[role] === record.dealer);
    if (record.status > 0n && (record.batchHash !== batchHash || !winner ||
        record.referenceCents !== batch.referenceCents || record.quoteCents <= 0n))
      throw new Error("The on-chain basket or dealer differs from the selected batch. Check the batch identifier.");
    if (record.status === 2n && (record.payableCents !== record.quoteCents ||
        record.executionHash !== batches.executionHash(profile.rfq, winner, record.quoteCents)))
      throw new Error("The payable or execution digest differs from this batch's confirmation.");
    snapshot = { number: block.number, timestamp: block.timestamp, status: Number(record.status), record, winner };
    if (snapshot.status >= 1) snapshot.confirmedQuotes = await confirmedQuotes(record);
    const pendingKey = snapshot.status === 0 ? "quoteTx" : snapshot.status === 1 ? "payableTx" : null;
    const hash = pendingKey && read(pendingKey);
    if (typeof hash === "string" && ethers.isHexString(hash, 32)) {
      const receipt = await provider.getTransactionReceipt(hash);
      if (receipt?.status === 0) {
        save(pendingKey, null);
        throw new Error("Transaction reverted. Check MetaMask activity before retrying. Transaction " + hash);
      }
    }
  }
  async function run(operation) {
    if (busy) return;
    busy = true;
    render();
    try {
      await operation();
      notify(nextStep(), snapshot?.status === 2 ? "success" : "info");
    } catch (error) {
      const rejected = error.code === 4001 || error.code === "ACTION_REJECTED";
      notify(rejected ? "MetaMask request cancelled. You can try again when ready." : (error.shortMessage || error.message || String(error)), "error");
    } finally {
      busy = false;
      render();
      if (refreshRequested) {
        refreshRequested = false;
        setTimeout(requestRefresh, 0);
      }
    }
  }
  function requestRefresh() {
    if (!provider) return;
    if (busy) { refreshRequested = true; return; }
    void run(updateState);
  }
  window.addEventListener("eip6963:announceProvider", event => {
    if (event.detail?.info?.rdns === "io.metamask") announcedWallet = event.detail.provider;
  });
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  async function connect() {
    if (!wallet) {
      wallet = announcedWallet || window.ethereum?.providers?.find(item => item.isMetaMask) || window.ethereum;
      if (!wallet) throw new Error("Open this local page in a browser with the MetaMask extension.");
      wallet.on?.("accountsChanged", requestRefresh);
      wallet.on?.("chainChanged", requestRefresh);
    }
    if (provider && activeAccount) {
      await wallet.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
    }
    await wallet.request({ method: "eth_requestAccounts" });
    if (Number(await wallet.request({ method: "eth_chainId" })) !== chainId)
      await wallet.request({ method: "wallet_switchEthereumChain", params: [{ chainId: ethers.toQuantity(chainId) }] });
    provider ||= new ethers.BrowserProvider(wallet, "any", { cacheTimeout: -1 });
    verifier ||= new ethers.Contract(contractAddress, abi, provider);
    await updateState();
  }
  async function sign(role) {
    await updateState();
    const isCustody = role === "custodian", pending = isCustody ? "payableTx" : "quoteTx";
    if (snapshot.status !== (isCustody ? 1 : 0) || read(pending)) throw new Error("This signature step is unavailable. Check the batch status.");
    await requireRole(role);
    const netCents = amount(role);
    if (netCents === null) throw new Error("Enter a positive USD amount with no more than two decimal places.");
    if (isCustody && netCents !== snapshot.record.quoteCents) throw new Error("The reported net proceeds must equal the selected quote.");
    const signer = await provider.getSigner(activeAccount);
    const validUntil = snapshot.timestamp + 24 * 3600;
    const data = isCustody ? custodyData(netCents) : quoteData(netCents, validUntil);
    const types = isCustody ? custodyTypes : quoteTypes;
    const signature = await signer.signTypedData(domain, types, data);
    if (!signatureMatches(role, types, data, signature)) throw new Error("The recovered signer differs from the registered account.");
    if (amount(role) !== netCents || read(pending)) throw new Error("The quote or batch changed while the wallet was signing. Review the current draft.");
    save(role, { signature, netCents: netCents.toString(), validUntil: isCustody ? undefined : validUntil });
  }
  function makeCallData(isCustody) {
    if (isCustody) {
      const sig = validCustody();
      if (!sig) throw new Error("Sign the settlement confirmation with Custodian first.");
      const data = custodyData(snapshot.record.quoteCents);
      return verifier.interface.encodeFunctionData("verifyPayable", [batch.batchId, data.executionHash, data.netCents, true, sig]);
    }
    const a = validQuote("dealerA"), b = validQuote("dealerB");
    if (!a || !b) throw new Error("Both dealers need valid, unexpired signatures before submission.");
    return verifier.interface.encodeFunctionData("verifyQuotes", [batch,
      { netCents: amount("dealerA"), validUntil: a.validUntil }, a.signature,
      { netCents: amount("dealerB"), validUntil: b.validUntil }, b.signature]);
  }
  async function send(isCustody) {
    const key = isCustody ? "payableTx" : "quoteTx";
    const broadcast = async () => {
      await updateState();
      if (snapshot.status !== (isCustody ? 1 : 0) || read(key)) throw new Error("Submission is pending or this batch step is unavailable.");
      await requireRole("platform");
      const tx = { from: roles.platform, to: contractAddress, data: makeCallData(isCustody) };
      await provider.call(tx);
      await requireRole("platform");
      if (tx.data !== makeCallData(isCustody)) throw new Error("A signed amount changed during the check. Review the batch before sending.");
      // A dropped connection after a wallet approval can leave the broadcast result unknown.
      save(key, "unconfirmed");
      try {
        const hash = await wallet.request({ method: "eth_sendTransaction", params: [tx] });
        if (!ethers.isHexString(hash, 32)) throw new Error("The wallet did not return a transaction hash. Check MetaMask activity.");
        save(key, hash);
      } catch (error) {
        if ([4001, 4100, -32602].includes(error.code)) save(key, null);
        throw error;
      }
      render();
      await updateState();
    };
    if (navigator.locks) {
      await navigator.locks.request(namespace + key, { ifAvailable: true }, async lock => {
        if (!lock) throw new Error("Another tab is submitting this batch transaction.");
        await broadcast();
      });
    } else await broadcast();
  }
  async function manualRefresh() {
    await updateState();
    const key = snapshot.status === 0 ? "quoteTx" : snapshot.status === 1 ? "payableTx" : null;
    if (key && read(key) === "unconfirmed" && window.confirm(
      "The last submission returned no hash. First check Platform activity in MetaMask. Select OK to allow a retry only if this transaction is neither pending nor confirmed."
    )) save(key, null);
  }
  async function changeBatch(value) {
    selectProfile(value);
    if (provider) await updateState();
  }
  element("batch-picker").onchange = event => {
    const value = batches.list().find(item => item.rfq === event.target.value);
    if (value && !busy) void run(() => changeBatch(value));
  };
  element("new-batch").onclick = () => {
    if (busy) return;
    element("batch-form").reset();
    element("batch-form").hidden = false;
    element("batch-label").focus();
  };
  element("cancel-batch").onclick = () => { element("batch-form").hidden = true; };
  element("batch-form").onsubmit = event => {
    event.preventDefault();
    void run(async () => {
      const value = batches.create({
        label: element("batch-label").value,
        stockBefore: element("stock-before").value,
        bondBefore: element("bond-before").value,
        stockSold: element("stock-sold").value,
        bondSold: element("bond-sold").value,
      });
      element("batch-form").reset();
      await changeBatch(value);
    });
  };
  for (const [role, inputId] of Object.entries(inputIds)) {
    element(inputId).oninput = event => {
      const isCustody = role === "custodian";
      if (busy || isLegacy() || activeAccount !== roles[role] || snapshot?.status !== (isCustody ? 1 : 0) ||
          read(isCustody ? "payableTx" : "quoteTx")) { render(); return; }
      const oldAmount = amount(role);
      save("draft:" + role, event.target.value);
      if (oldAmount !== amount(role)) save(role, null);
      render();
      notify(nextStep());
    };
  }
  element("connect").onclick = () => run(connect);
  element("refresh").onclick = () => run(manualRefresh);
  element("sign-a").onclick = () => run(() => sign("dealerA"));
  element("sign-b").onclick = () => run(() => sign("dealerB"));
  element("sign-custody").onclick = () => run(() => sign("custodian"));
  element("submit-quotes").onclick = () => run(() => send(false));
  element("submit-payable").onclick = () => run(() => send(true));
  window.addEventListener("storage", event => {
    if (event.key?.startsWith(prefix + "profile:")) refreshPicker();
    if (event.key?.startsWith(namespace)) requestRefresh();
  });
  selectProfile(batches.list().find(item => item.rfq === localStorage.getItem(selectedKey)) || batches.legacy);
  render();
  notify(nextStep());
})();
