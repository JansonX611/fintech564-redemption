/* global ethers */
(() => {
  "use strict";

  const rfqPrefix = "FINTECH564-SEPOLIA-REDEMPTION-";
  const profilePrefix = "fintech564:11155111:0x0A95765FCd8Ad545950Bd7387164339C3ddb1087:profile:";
  const maxUint256 = (1n << 256n) - 1n;
  const legacy = Object.freeze({
    rfq: rfqPrefix + "001",
    label: "Redemption batch 001",
    stockBeforeCents: "600000000",
    bondBeforeCents: "400000000",
    stockSoldCents: "78000000",
    bondSoldCents: "22000000",
  });

  function unsignedCents(digits) {
    if (typeof digits !== "string" || !/^\d+$/.test(digits)) throw new Error("Invalid amount in cents.");
    const significant = digits.replace(/^0+/, "") || "0";
    if (significant.length > 78) throw new Error("The amount exceeds the supported range.");
    const cents = BigInt(significant);
    if (cents > maxUint256) throw new Error("The amount exceeds the supported range.");
    return cents;
  }

  function usdToCents(text) {
    const usd = String(text ?? "").trim().replace(/^\$/, "");
    if (!/^(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?|\.\d{1,2})$/.test(usd)) {
      throw new Error("Enter a nonnegative USD amount with up to two decimal places.");
    }
    const [whole, fraction = ""] = usd.replaceAll(",", "").split(".");
    return unsignedCents((whole || "0") + fraction.padEnd(2, "0"));
  }

  function formatMoney(cents) {
    const value = BigInt(cents);
    const abs = value < 0n ? -value : value;
    const dollars = (abs / 100n).toLocaleString("en-US");
    return (value < 0n ? "-$" : "$") + dollars + "." + (abs % 100n).toString().padStart(2, "0");
  }

  function batchFor(profile) {
    if (typeof profile.rfq !== "string" || !profile.rfq.startsWith(rfqPrefix) || !profile.label?.trim()) {
      throw new Error("Invalid redemption batch identifier or name.");
    }
    const stockBeforeCents = unsignedCents(profile.stockBeforeCents);
    const bondBeforeCents = unsignedCents(profile.bondBeforeCents);
    const stockSoldCents = unsignedCents(profile.stockSoldCents);
    const bondSoldCents = unsignedCents(profile.bondSoldCents);
    const referenceCents = stockSoldCents + bondSoldCents;
    if (referenceCents === 0n || referenceCents > maxUint256) throw new Error("Enter a positive, supported sale value.");
    if (stockSoldCents > stockBeforeCents || bondSoldCents > bondBeforeCents) {
      throw new Error("Each sale must fit within the fund’s holdings for that asset.");
    }
    const stockRemaining = stockBeforeCents - stockSoldCents;
    const remaining = stockRemaining + bondBeforeCents - bondSoldCents;
    if (remaining === 0n || remaining > maxUint256) throw new Error("The fund must retain a positive, supported portfolio value.");
    if (stockRemaining * 100n < remaining * 58n || stockRemaining * 100n > remaining * 62n) {
      throw new Error("The planned sale must leave the fund within its 58% to 62% stock allocation.");
    }
    // The signed batch also binds the starting holdings and reference value via its ABI-encoded fields.
    const basket = profile.rfq + "|simulated reference snapshot v1|sale:stock=" + stockSoldCents + ",bond=" + bondSoldCents + " USD cents";
    return { batchId: ethers.id(profile.rfq), basketHash: ethers.id(basket), referenceCents,
      stockBeforeCents, bondBeforeCents, stockSoldCents, bondSoldCents };
  }

  function equityPercent(batch) {
    const stockRemaining = batch.stockBeforeCents - batch.stockSoldCents;
    const remaining = stockRemaining + batch.bondBeforeCents - batch.bondSoldCents;
    const hundredths = (stockRemaining * 10000n + remaining / 2n) / remaining;
    return (hundredths / 100n) + "." + (hundredths % 100n).toString().padStart(2, "0") + "%";
  }

  function executionHash(rfq, dealerRole, netCents) {
    const dealer = { dealerA: "A", dealerB: "B" }[dealerRole];
    if (dealer !== "A" && dealer !== "B") throw new Error("Invalid executing dealer.");
    return ethers.id(rfq + "|simulated execution record v1|dealer=" + dealer + "|fully settled|net=" + netCents + " USD cents");
  }

  function list() {
    const profiles = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(profilePrefix)) continue;
      try {
        const profile = JSON.parse(localStorage.getItem(key));
        if (profile.rfq === legacy.rfq || key !== profilePrefix + profile.rfq) continue;
        batchFor(profile);
        profiles.push(profile);
      } catch { /* Ignore an unreadable local draft without hiding other batches. */ }
    }
    profiles.sort((a, b) => a.label.localeCompare(b.label, "en-US", { numeric: true }) || a.rfq.localeCompare(b.rfq));
    return [legacy, ...profiles];
  }

  function create({ label, stockBefore, bondBefore, stockSold, bondSold }) {
    const name = String(label ?? "").trim();
    if (!name) throw new Error("Enter a name for the new redemption batch.");
    if (list().some(profile => profile.label.toLowerCase() === name.toLowerCase())) {
      throw new Error("A batch with this name is already saved. Enter a different name.");
    }
    const profile = {
      rfq: rfqPrefix + crypto.randomUUID(),
      label: name,
      stockBeforeCents: usdToCents(stockBefore).toString(),
      bondBeforeCents: usdToCents(bondBefore).toString(),
      stockSoldCents: usdToCents(stockSold).toString(),
      bondSoldCents: usdToCents(bondSold).toString(),
    };
    batchFor(profile);
    localStorage.setItem(profilePrefix + profile.rfq, JSON.stringify(profile));
    return profile;
  }

  window.RedemptionBatches = Object.freeze({ legacy, list, create, batchFor, usdToCents, formatMoney, equityPercent, executionHash });
})();
