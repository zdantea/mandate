// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @notice Minimal interface of the Aevum starter kit's Checkout contract.
interface ICheckout {
    function pay(bytes32 orderId, uint256 amount) external;
}

/// @title MandateVault
/// @notice Scoped spending authority for AI agents, enforced on-chain.
///
/// An owner deposits tUSD8 into the vault and issues *mandates* to agents.
/// A mandate is a session key (the agent's address) wrapped in rules the
/// contract enforces on every payment:
///
///   - a per-payment cap and a rolling daily cap,
///   - a payee allowlist (who the agent may pay at all),
///   - an approval threshold: payments above it pause until the owner
///     approves them in a separate transaction,
///   - an expiry, instant revocation, and session-key rotation,
///   - invoice idempotency: one invoice id can be paid once per mandate.
///
/// The agent never holds the owner's keys and never holds funds. It pays
/// either directly (`pay`, agent pays gas) or gaslessly by signing an
/// EIP-712 payment intent that anyone can relay (`payWithIntent`). Every
/// state change emits an event, so the full audit trail — deposits,
/// mandates, payments, approvals, revocations — is readable from logs.
///
/// Payments can go to a plain address or into a merchant's Checkout
/// contract from the Aevum starter kit (`payCheckout`), so an agent can
/// settle real merchant orders inside its mandate.
contract MandateVault is ReentrancyGuard, EIP712 {
    using SafeERC20 for IERC20;

    struct Mandate {
        address owner;
        address agent;
        uint256 perPaymentCap;
        uint256 dailyCap;
        /// @dev Payments strictly above this need owner approval.
        ///      0 = approve everything; type(uint256).max = approve nothing.
        uint256 approvalThreshold;
        uint64 expiresAt; // 0 = no expiry
        bool allowAnyPayee;
        bool active;
        uint256 spentToday;
        uint32 spendDay;
        uint256 intentNonce;
    }

    struct ApprovalRequest {
        uint256 mandateId;
        address payee;
        address checkout; // address(0) = plain transfer to payee
        bytes32 invoiceId; // doubles as the Checkout order id
        uint256 amount;
        uint64 requestedAt;
        uint8 status; // 0 pending, 1 executed, 2 rejected
    }

    bytes32 public constant INTENT_TYPEHASH = keccak256(
        "PaymentIntent(uint256 mandateId,address payee,address checkout,uint256 amount,bytes32 invoiceId,uint256 nonce,uint256 deadline)"
    );

    IERC20 public immutable token;

    uint256 public nextMandateId = 1;
    uint256 public nextRequestId = 1;

    mapping(uint256 mandateId => Mandate) public mandates;
    mapping(uint256 mandateId => mapping(address payee => bool)) public payeeAllowed;
    mapping(address owner => uint256) public balances;
    mapping(uint256 mandateId => mapping(bytes32 invoiceId => bool)) public invoicePaid;
    mapping(uint256 requestId => ApprovalRequest) public requests;

    event Deposited(address indexed owner, uint256 amount);
    event Withdrawn(address indexed owner, uint256 amount);
    event MandateCreated(
        uint256 indexed mandateId,
        address indexed owner,
        address indexed agent,
        uint256 perPaymentCap,
        uint256 dailyCap,
        uint256 approvalThreshold,
        uint64 expiresAt,
        bool allowAnyPayee
    );
    event PayeeUpdated(uint256 indexed mandateId, address indexed payee, bool allowed);
    event CapsUpdated(
        uint256 indexed mandateId, uint256 perPaymentCap, uint256 dailyCap, uint256 approvalThreshold, uint64 expiresAt
    );
    event AgentRotated(uint256 indexed mandateId, address indexed oldAgent, address indexed newAgent);
    event MandateRevoked(uint256 indexed mandateId);
    event Paid(
        uint256 indexed mandateId,
        address indexed agent,
        address indexed payee,
        uint256 amount,
        bytes32 invoiceId,
        address checkout
    );
    event ApprovalRequested(
        uint256 indexed requestId,
        uint256 indexed mandateId,
        address payee,
        uint256 amount,
        bytes32 invoiceId,
        address checkout
    );
    event Approved(uint256 indexed requestId, uint256 indexed mandateId);
    event Rejected(uint256 indexed requestId, uint256 indexed mandateId);

    error ZeroAddress();
    error ZeroAmount();
    error NotMandateOwner();
    error NotAgent();
    error MandateNotFound();
    error MandateInactive();
    error MandateExpired();
    error PerPaymentCapExceeded(uint256 amount, uint256 cap);
    error DailyCapExceeded(uint256 amount, uint256 remainingToday);
    error PayeeNotAllowed(address payee);
    error InvoiceAlreadyPaid(bytes32 invoiceId);
    error InsufficientVaultBalance(uint256 amount, uint256 balance);
    error RequestNotPending();
    error IntentExpired();
    error InvalidIntentSignature();

    constructor(IERC20 token_) EIP712("MandateVault", "1") {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    // ------------------------------------------------------------------
    // Vault funding
    // ------------------------------------------------------------------

    /// @notice Deposit tUSD8 into your vault balance. Mandates you issue
    ///         draw from this balance and nothing else.
    function deposit(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        balances[msg.sender] += amount;
        token.safeTransferFrom(msg.sender, address(this), amount);
        emit Deposited(msg.sender, amount);
    }

    /// @notice Withdraw unspent vault balance back to your wallet.
    function withdraw(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        uint256 bal = balances[msg.sender];
        if (bal < amount) revert InsufficientVaultBalance(amount, bal);
        balances[msg.sender] = bal - amount;
        token.safeTransfer(msg.sender, amount);
        emit Withdrawn(msg.sender, amount);
    }

    // ------------------------------------------------------------------
    // Mandate administration (owner only)
    // ------------------------------------------------------------------

    function createMandate(
        address agent,
        uint256 perPaymentCap,
        uint256 dailyCap,
        uint256 approvalThreshold,
        uint64 expiresAt,
        bool allowAnyPayee
    ) external returns (uint256 mandateId) {
        if (agent == address(0)) revert ZeroAddress();
        mandateId = nextMandateId++;
        mandates[mandateId] = Mandate({
            owner: msg.sender,
            agent: agent,
            perPaymentCap: perPaymentCap,
            dailyCap: dailyCap,
            approvalThreshold: approvalThreshold,
            expiresAt: expiresAt,
            allowAnyPayee: allowAnyPayee,
            active: true,
            spentToday: 0,
            spendDay: _today(),
            intentNonce: 0
        });
        emit MandateCreated(
            mandateId, msg.sender, agent, perPaymentCap, dailyCap, approvalThreshold, expiresAt, allowAnyPayee
        );
    }

    function setPayee(uint256 mandateId, address payee, bool allowed) external {
        _onlyOwner(mandateId);
        if (payee == address(0)) revert ZeroAddress();
        payeeAllowed[mandateId][payee] = allowed;
        emit PayeeUpdated(mandateId, payee, allowed);
    }

    function updateCaps(
        uint256 mandateId,
        uint256 perPaymentCap,
        uint256 dailyCap,
        uint256 approvalThreshold,
        uint64 expiresAt
    ) external {
        _onlyOwner(mandateId);
        Mandate storage m = mandates[mandateId];
        m.perPaymentCap = perPaymentCap;
        m.dailyCap = dailyCap;
        m.approvalThreshold = approvalThreshold;
        m.expiresAt = expiresAt;
        emit CapsUpdated(mandateId, perPaymentCap, dailyCap, approvalThreshold, expiresAt);
    }

    /// @notice Rotate the session key. Outstanding signed intents from the
    ///         old key die with the nonce bump.
    function rotateAgent(uint256 mandateId, address newAgent) external {
        _onlyOwner(mandateId);
        if (newAgent == address(0)) revert ZeroAddress();
        Mandate storage m = mandates[mandateId];
        address oldAgent = m.agent;
        m.agent = newAgent;
        m.intentNonce++;
        emit AgentRotated(mandateId, oldAgent, newAgent);
    }

    /// @notice Kill a mandate immediately. Pending approval requests can
    ///         no longer execute (approve re-checks `active`).
    function revokeMandate(uint256 mandateId) external {
        _onlyOwner(mandateId);
        mandates[mandateId].active = false;
        emit MandateRevoked(mandateId);
    }

    // ------------------------------------------------------------------
    // Agent payments
    // ------------------------------------------------------------------

    /// @notice Pay `payee` from the mandate owner's vault balance.
    /// @return requestId 0 if settled immediately; otherwise the id of the
    ///         approval request the owner must approve.
    function pay(uint256 mandateId, address payee, uint256 amount, bytes32 invoiceId)
        external
        nonReentrant
        returns (uint256 requestId)
    {
        _onlyAgent(mandateId);
        return _executePayment(mandateId, payee, address(0), amount, invoiceId);
    }

    /// @notice Pay a merchant's Checkout order inside the mandate. The
    ///         allowlist is checked against the Checkout contract address.
    function payCheckout(uint256 mandateId, address checkout, bytes32 orderId, uint256 amount)
        external
        nonReentrant
        returns (uint256 requestId)
    {
        _onlyAgent(mandateId);
        if (checkout == address(0)) revert ZeroAddress();
        return _executePayment(mandateId, checkout, checkout, amount, orderId);
    }

    /// @notice Gasless payment: the agent signs an EIP-712 intent off-chain
    ///         and anyone (a relayer, the merchant, the owner) submits it.
    ///         The agent needs no tQDAY and never touches funds.
    function payWithIntent(
        uint256 mandateId,
        address payee,
        address checkout,
        uint256 amount,
        bytes32 invoiceId,
        uint256 deadline,
        bytes calldata signature
    ) external nonReentrant returns (uint256 requestId) {
        Mandate storage m = _mandate(mandateId);
        if (block.timestamp > deadline) revert IntentExpired();
        bytes32 digest = _hashTypedDataV4(
            keccak256(
                abi.encode(
                    INTENT_TYPEHASH, mandateId, payee, checkout, amount, invoiceId, m.intentNonce, deadline
                )
            )
        );
        if (ECDSA.recover(digest, signature) != m.agent) revert InvalidIntentSignature();
        m.intentNonce++;
        return _executePayment(mandateId, payee, checkout, amount, invoiceId);
    }

    // ------------------------------------------------------------------
    // Owner approvals
    // ------------------------------------------------------------------

    /// @notice Approve a pending request. Caps, allowlist, expiry and
    ///         balance are re-checked at execution time.
    function approveRequest(uint256 requestId) external nonReentrant {
        ApprovalRequest storage r = requests[requestId];
        if (r.status != 0 || r.mandateId == 0) revert RequestNotPending();
        _onlyOwner(r.mandateId);
        Mandate storage m = mandates[r.mandateId];
        _validate(m, r.mandateId, r.payee, r.amount, false);
        r.status = 1;
        _settle(m, r.mandateId, r.payee, r.checkout, r.amount, r.invoiceId);
        emit Approved(requestId, r.mandateId);
    }

    /// @notice Reject a pending request and release its invoice id, so the
    ///         agent may retry under different terms.
    function rejectRequest(uint256 requestId) external {
        ApprovalRequest storage r = requests[requestId];
        if (r.status != 0 || r.mandateId == 0) revert RequestNotPending();
        _onlyOwner(r.mandateId);
        r.status = 2;
        invoicePaid[r.mandateId][r.invoiceId] = false;
        emit Rejected(requestId, r.mandateId);
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    function getMandate(uint256 mandateId) external view returns (Mandate memory) {
        return mandates[mandateId];
    }

    function getRequest(uint256 requestId) external view returns (ApprovalRequest memory) {
        return requests[requestId];
    }

    function spentTodayOf(uint256 mandateId) public view returns (uint256) {
        Mandate storage m = mandates[mandateId];
        return m.spendDay == _today() ? m.spentToday : 0;
    }

    function remainingToday(uint256 mandateId) external view returns (uint256) {
        Mandate storage m = mandates[mandateId];
        uint256 spent = spentTodayOf(mandateId);
        return spent >= m.dailyCap ? 0 : m.dailyCap - spent;
    }

    function isPayeeAllowed(uint256 mandateId, address payee) external view returns (bool) {
        Mandate storage m = mandates[mandateId];
        return m.allowAnyPayee || payeeAllowed[mandateId][payee];
    }

    /// @notice The EIP-712 digest an agent signs for `payWithIntent`.
    function intentDigest(
        uint256 mandateId,
        address payee,
        address checkout,
        uint256 amount,
        bytes32 invoiceId,
        uint256 nonce,
        uint256 deadline
    ) external view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(INTENT_TYPEHASH, mandateId, payee, checkout, amount, invoiceId, nonce, deadline))
        );
    }

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

    function _executePayment(uint256 mandateId, address payee, address checkout, uint256 amount, bytes32 invoiceId)
        internal
        returns (uint256 requestId)
    {
        Mandate storage m = mandates[mandateId];
        _validate(m, mandateId, payee, amount, true);
        if (invoicePaid[mandateId][invoiceId]) revert InvoiceAlreadyPaid(invoiceId);
        // Reserve the invoice up front so it can never be paid twice,
        // whether this settles now or waits for approval.
        invoicePaid[mandateId][invoiceId] = true;

        if (amount > m.approvalThreshold) {
            requestId = nextRequestId++;
            requests[requestId] = ApprovalRequest({
                mandateId: mandateId,
                payee: payee,
                checkout: checkout,
                invoiceId: invoiceId,
                amount: amount,
                requestedAt: uint64(block.timestamp),
                status: 0
            });
            emit ApprovalRequested(requestId, mandateId, payee, amount, invoiceId, checkout);
            return requestId;
        }

        _settle(m, mandateId, payee, checkout, amount, invoiceId);
        return 0;
    }

    /// @dev All mandate rules in one place. `checkInvoice` is false on the
    ///      approval path, where the invoice was reserved at request time.
    function _validate(Mandate storage m, uint256 mandateId, address payee, uint256 amount, bool checkInvoice)
        internal
        view
    {
        if (m.owner == address(0)) revert MandateNotFound();
        if (!m.active) revert MandateInactive();
        if (m.expiresAt != 0 && block.timestamp > m.expiresAt) revert MandateExpired();
        if (amount == 0) revert ZeroAmount();
        if (payee == address(0)) revert ZeroAddress();
        if (amount > m.perPaymentCap) revert PerPaymentCapExceeded(amount, m.perPaymentCap);
        if (!m.allowAnyPayee && !payeeAllowed[mandateId][payee]) revert PayeeNotAllowed(payee);
        uint256 spent = m.spendDay == _today() ? m.spentToday : 0;
        if (spent + amount > m.dailyCap) {
            revert DailyCapExceeded(amount, spent >= m.dailyCap ? 0 : m.dailyCap - spent);
        }
        uint256 bal = balances[m.owner];
        if (bal < amount) revert InsufficientVaultBalance(amount, bal);
        if (checkInvoice) {
            // Invoice uniqueness is checked by the caller so the error can
            // carry the id; nothing to do here.
        }
    }

    function _settle(
        Mandate storage m,
        uint256 mandateId,
        address payee,
        address checkout,
        uint256 amount,
        bytes32 invoiceId
    ) internal {
        uint32 today = _today();
        if (m.spendDay != today) {
            m.spendDay = today;
            m.spentToday = 0;
        }
        m.spentToday += amount;
        balances[m.owner] -= amount;

        if (checkout == address(0)) {
            token.safeTransfer(payee, amount);
        } else {
            token.forceApprove(checkout, amount);
            ICheckout(checkout).pay(invoiceId, amount);
        }
        emit Paid(mandateId, m.agent, payee, amount, invoiceId, checkout);
    }

    function _mandate(uint256 mandateId) internal view returns (Mandate storage m) {
        m = mandates[mandateId];
        if (m.owner == address(0)) revert MandateNotFound();
    }

    function _onlyOwner(uint256 mandateId) internal view {
        Mandate storage m = _mandate(mandateId);
        if (msg.sender != m.owner) revert NotMandateOwner();
    }

    function _onlyAgent(uint256 mandateId) internal view {
        Mandate storage m = _mandate(mandateId);
        if (msg.sender != m.agent) revert NotAgent();
    }

    function _today() internal view returns (uint32) {
        return uint32(block.timestamp / 1 days);
    }
}
