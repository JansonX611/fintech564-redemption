// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @notice Verifies the sale and payable for a simulated, single-investor, all-sale redemption.
contract RedemptionVerifier is EIP712 {
    enum Status { Unseen, Selected, PayableVerified }

    struct Batch {
        bytes32 batchId;
        bytes32 basketHash;
        uint256 referenceCents;
        uint256 stockBeforeCents;
        uint256 bondBeforeCents;
        uint256 stockSoldCents;
        uint256 bondSoldCents;
    }

    struct Quote {
        uint256 netCents;
        uint256 validUntil;
    }

    struct Record {
        bytes32 batchHash;
        address dealer;
        uint256 referenceCents;
        uint256 quoteCents;
        uint256 payableCents;
        bytes32 executionHash;
        Status status;
    }

    bytes32 private constant QUOTE_TYPEHASH =
        keccak256("DealerQuote(bytes32 batchHash,bytes32 ruleHash,uint256 netCents,uint256 validUntil)");
    bytes32 private constant CUSTODY_TYPEHASH = keccak256(
        "CustodyConfirmation(bytes32 batchHash,bytes32 ruleHash,address dealer,bytes32 executionHash,uint256 netCents,bool fullySettled)"
    );

    address public immutable platform;
    address public immutable dealerA;
    address public immutable dealerB;
    address public immutable custodian;
    bytes32 public immutable ruleHash;
    mapping(bytes32 batchId => Record) public batches;

    error InvalidRoles();
    error InvalidRule();
    error PlatformOnly();
    error InvalidBatch();
    error AllocationOutOfRange();
    error InvalidQuote();
    error ExpiredQuote();
    error InvalidSigner();
    error InvalidState();
    error SettlementMismatch();

    event QuotesVerified(
        bytes32 indexed batchId, bytes32 batchHash, address indexed dealer, uint256 quoteACents, uint256 quoteBCents
    );
    event PayableVerified(
        bytes32 indexed batchId, bytes32 indexed executionHash, uint256 referenceCents, uint256 payableCents
    );

    constructor(address dealerA_, address dealerB_, address custodian_, bytes32 ruleHash_)
        EIP712("RedemptionVerifier", "1")
    {
        if (
            dealerA_ == address(0) || dealerB_ == address(0) || custodian_ == address(0) ||
            dealerA_ == dealerB_ || dealerA_ == custodian_ || dealerB_ == custodian_ ||
            msg.sender == dealerA_ || msg.sender == dealerB_ || msg.sender == custodian_
        ) revert InvalidRoles();
        if (ruleHash_ == bytes32(0)) revert InvalidRule();
        platform = msg.sender;
        dealerA = dealerA_;
        dealerB = dealerB_;
        custodian = custodian_;
        ruleHash = ruleHash_;
    }

    modifier onlyPlatform() {
        if (msg.sender != platform) revert PlatformOnly();
        _;
    }

    function verifyQuotes(
        Batch calldata batch, Quote calldata quoteA, bytes calldata signatureA, Quote calldata quoteB, bytes calldata signatureB
    ) external onlyPlatform {
        Record storage record = batches[batch.batchId];
        if (record.status != Status.Unseen) revert InvalidState();
        _validateBasket(batch);
        bytes32 batchHash = keccak256(abi.encode(batch));
        _validateQuote(batchHash, quoteA, signatureA, dealerA);
        _validateQuote(batchHash, quoteB, signatureB, dealerB);

        // Both quotes are for the same sale. Dealer A wins ties under the fixed V1 rule.
        bool selectA = quoteA.netCents >= quoteB.netCents;
        record.batchHash = batchHash;
        record.dealer = selectA ? dealerA : dealerB;
        record.referenceCents = batch.referenceCents;
        record.quoteCents = selectA ? quoteA.netCents : quoteB.netCents;
        record.status = Status.Selected;
        emit QuotesVerified(batch.batchId, batchHash, record.dealer, quoteA.netCents, quoteB.netCents);
    }

    function verifyPayable(
        bytes32 batchId, bytes32 executionHash, uint256 netCents, bool fullySettled, bytes calldata signature
    ) external onlyPlatform {
        Record storage record = batches[batchId];
        if (record.status != Status.Selected) revert InvalidState();
        if (!fullySettled || executionHash == bytes32(0) || netCents != record.quoteCents) revert SettlementMismatch();

        bytes32 confirmationHash = keccak256(
            abi.encode(CUSTODY_TYPEHASH, record.batchHash, ruleHash, record.dealer, executionHash, netCents, fullySettled)
        );
        if (ECDSA.recover(_hashTypedDataV4(confirmationHash), signature) != custodian) revert InvalidSigner();

        // The sole redeemer receives all confirmed proceeds. The reference spread is already included.
        record.payableCents = netCents;
        record.executionHash = executionHash;
        record.status = Status.PayableVerified;
        emit PayableVerified(batchId, executionHash, record.referenceCents, netCents);
    }

    function _validateBasket(Batch calldata batch) private pure {
        if (
            batch.batchId == bytes32(0) || batch.basketHash == bytes32(0) || batch.referenceCents == 0 ||
            batch.stockSoldCents > batch.stockBeforeCents || batch.bondSoldCents > batch.bondBeforeCents ||
            batch.stockSoldCents > batch.referenceCents || batch.bondSoldCents != batch.referenceCents - batch.stockSoldCents
        ) revert InvalidBatch();

        uint256 remainingStock = batch.stockBeforeCents - batch.stockSoldCents;
        uint256 remainingBond = batch.bondBeforeCents - batch.bondSoldCents;
        uint256 remainingTotal = remainingStock + remainingBond;
        if (remainingTotal == 0) revert InvalidBatch();
        uint256 minimumStock = Math.mulDiv(remainingTotal, 58, 100, Math.Rounding.Ceil);
        uint256 maximumStock = Math.mulDiv(remainingTotal, 62, 100);
        if (remainingStock < minimumStock || remainingStock > maximumStock) revert AllocationOutOfRange();
    }

    function _validateQuote(bytes32 batchHash, Quote calldata quote, bytes calldata signature, address dealer) private view {
        if (quote.netCents == 0) revert InvalidQuote();
        if (block.timestamp > quote.validUntil) revert ExpiredQuote();
        bytes32 quoteHash = keccak256(abi.encode(QUOTE_TYPEHASH, batchHash, ruleHash, quote.netCents, quote.validUntil));
        if (ECDSA.recover(_hashTypedDataV4(quoteHash), signature) != dealer) revert InvalidSigner();
    }
}
