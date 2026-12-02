// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MandateVault} from "../src/MandateVault.sol";
import {MockUSD8} from "../src/MockUSD8.sol";
import {Checkout} from "../src/Checkout.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract MandateVaultTest is Test {
    MockUSD8 token;
    MandateVault vault;
    Checkout checkout;

    address owner = makeAddr("owner");
    address agent = makeAddr("agent");
    address relayer = makeAddr("relayer");
    address dataApi = makeAddr("dataApi");
    address computeCloud = makeAddr("computeCloud");
    address stranger = makeAddr("stranger");
    address merchant = makeAddr("merchant");

    uint256 agentKey = 0xA6E17;

    uint256 constant U = 1e6; // 1 tUSD8

    function setUp() public {
        token = new MockUSD8();
        vault = new MandateVault(IERC20(address(token)));
        checkout = new Checkout(IERC20(address(token)), merchant);
        agent = vm.addr(agentKey);

        token.mint(owner, 100 * U);
        vm.startPrank(owner);
        token.approve(address(vault), type(uint256).max);
        vault.deposit(10 * U);
        vm.stopPrank();
    }

    function _mandate() internal returns (uint256 id) {
        vm.startPrank(owner);
        id = vault.createMandate(agent, U / 2, U, U / 4, 0, false);
        vault.setPayee(id, dataApi, true);
        vault.setPayee(id, computeCloud, true);
        vm.stopPrank();
    }

    function _inv(string memory s) internal pure returns (bytes32) {
        return keccak256(bytes(s));
    }

    // ---------------------------------------------------------------
    // Funding
    // ---------------------------------------------------------------

    function test_deposit_and_withdraw() public {
        assertEq(vault.balances(owner), 10 * U);
        vm.prank(owner);
        vault.withdraw(4 * U);
        assertEq(vault.balances(owner), 6 * U);
        assertEq(token.balanceOf(owner), 94 * U);
    }

    function test_withdraw_too_much_reverts() public {
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(MandateVault.InsufficientVaultBalance.selector, 11 * U, 10 * U)
        );
        vault.withdraw(11 * U);
    }

    // ---------------------------------------------------------------
    // Happy path payments
    // ---------------------------------------------------------------

    function test_agent_pays_under_threshold() public {
        uint256 id = _mandate();
        vm.prank(agent);
        uint256 req = vault.pay(id, dataApi, U / 10, _inv("inv-1"));
        assertEq(req, 0);
        assertEq(token.balanceOf(dataApi), U / 10);
        assertEq(vault.balances(owner), 10 * U - U / 10);
        assertEq(vault.spentTodayOf(id), U / 10);
        assertEq(vault.remainingToday(id), U - U / 10);
    }

    function test_paid_event_emitted() public {
        uint256 id = _mandate();
        vm.expectEmit(true, true, true, true, address(vault));
        emit MandateVault.Paid(id, agent, dataApi, U / 10, _inv("inv-1"), address(0));
        vm.prank(agent);
        vault.pay(id, dataApi, U / 10, _inv("inv-1"));
    }

    function test_only_agent_can_pay() public {
        uint256 id = _mandate();
        vm.prank(stranger);
        vm.expectRevert(MandateVault.NotAgent.selector);
        vault.pay(id, dataApi, U / 10, _inv("inv-1"));
    }

    // ---------------------------------------------------------------
    // Caps and allowlist
    // ---------------------------------------------------------------

    function test_per_payment_cap() public {
        uint256 id = _mandate();
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(MandateVault.PerPaymentCapExceeded.selector, (U * 6) / 10, U / 2)
        );
        vault.pay(id, dataApi, (U * 6) / 10, _inv("inv-big"));
    }

    function test_daily_cap() public {
        uint256 id = _mandate();
        vm.startPrank(agent);
        vault.pay(id, dataApi, U / 4, _inv("a"));
        vault.pay(id, dataApi, U / 4, _inv("b"));
        vault.pay(id, dataApi, U / 4, _inv("c"));
        vault.pay(id, dataApi, U / 4, _inv("d")); // daily cap now full (1.0)
        vm.expectRevert(abi.encodeWithSelector(MandateVault.DailyCapExceeded.selector, 1, 0));
        vault.pay(id, dataApi, 1, _inv("e"));
        vm.stopPrank();
    }

    function test_daily_cap_resets_next_day() public {
        uint256 id = _mandate();
        vm.prank(agent);
        vault.pay(id, dataApi, U / 4, _inv("a"));
        assertEq(vault.spentTodayOf(id), U / 4);
        vm.warp(block.timestamp + 1 days);
        assertEq(vault.spentTodayOf(id), 0);
        vm.prank(agent);
        vault.pay(id, dataApi, U / 4, _inv("b"));
        assertEq(vault.spentTodayOf(id), U / 4);
    }

    function test_payee_not_allowed() public {
        uint256 id = _mandate();
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(MandateVault.PayeeNotAllowed.selector, stranger));
        vault.pay(id, stranger, U / 10, _inv("inv-x"));
    }

    function test_allow_any_payee() public {
        vm.prank(owner);
        uint256 id = vault.createMandate(agent, U / 2, U, U / 4, 0, true);
        vm.prank(agent);
        vault.pay(id, stranger, U / 10, _inv("inv-any"));
        assertEq(token.balanceOf(stranger), U / 10);
    }

    function test_invoice_cannot_be_paid_twice() public {
        uint256 id = _mandate();
        vm.startPrank(agent);
        vault.pay(id, dataApi, U / 10, _inv("dup"));
        vm.expectRevert(
            abi.encodeWithSelector(MandateVault.InvoiceAlreadyPaid.selector, _inv("dup"))
        );
        vault.pay(id, dataApi, U / 10, _inv("dup"));
        vm.stopPrank();
    }

    function test_insufficient_vault_balance() public {
        vm.startPrank(owner);
        uint256 id = vault.createMandate(agent, 100 * U, 100 * U, type(uint256).max, 0, true);
        vm.stopPrank();
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(MandateVault.InsufficientVaultBalance.selector, 11 * U, 10 * U)
        );
        vault.pay(id, dataApi, 11 * U, _inv("too-big"));
    }

    // ---------------------------------------------------------------
    // Approval flow
    // ---------------------------------------------------------------

    function test_above_threshold_requests_approval() public {
        uint256 id = _mandate();
        vm.prank(agent);
        uint256 req = vault.pay(id, computeCloud, (U * 4) / 10, _inv("gpu-1"));
        assertEq(req, 1);
        // Funds have not moved yet.
        assertEq(token.balanceOf(computeCloud), 0);
        assertEq(vault.balances(owner), 10 * U);

        vm.prank(owner);
        vault.approveRequest(req);
        assertEq(token.balanceOf(computeCloud), (U * 4) / 10);
        assertEq(vault.balances(owner), 10 * U - (U * 4) / 10);
        assertEq(vault.spentTodayOf(id), (U * 4) / 10);
    }

    function test_reject_releases_invoice() public {
        uint256 id = _mandate();
        vm.prank(agent);
        uint256 req = vault.pay(id, computeCloud, (U * 4) / 10, _inv("gpu-1"));
        vm.prank(owner);
        vault.rejectRequest(req);
        assertEq(token.balanceOf(computeCloud), 0);
        // Agent can retry the same invoice under the threshold.
        vm.prank(agent);
        uint256 req2 = vault.pay(id, computeCloud, U / 5, _inv("gpu-1"));
        assertEq(req2, 0);
        assertEq(token.balanceOf(computeCloud), U / 5);
    }

    function test_only_owner_approves() public {
        uint256 id = _mandate();
        vm.prank(agent);
        uint256 req = vault.pay(id, computeCloud, (U * 4) / 10, _inv("gpu-1"));
        vm.prank(stranger);
        vm.expectRevert(MandateVault.NotMandateOwner.selector);
        vault.approveRequest(req);
    }

    function test_approval_rechecks_daily_cap() public {
        uint256 id = _mandate();
        vm.prank(agent);
        uint256 req = vault.pay(id, computeCloud, U / 2, _inv("gpu-1")); // pending, 0.5
        vm.startPrank(agent);
        vault.pay(id, dataApi, U / 4, _inv("a"));
        vault.pay(id, dataApi, U / 4, _inv("b"));
        vault.pay(id, dataApi, U / 4, _inv("c")); // spent 0.75 today
        vm.stopPrank();
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(MandateVault.DailyCapExceeded.selector, U / 2, U / 4)
        );
        vault.approveRequest(req);
        // Next day the same approval goes through.
        vm.warp(block.timestamp + 1 days);
        vm.prank(owner);
        vault.approveRequest(req);
        assertEq(token.balanceOf(computeCloud), U / 2);
    }

    function test_approval_blocked_after_revoke() public {
        uint256 id = _mandate();
        vm.prank(agent);
        uint256 req = vault.pay(id, computeCloud, (U * 4) / 10, _inv("gpu-1"));
        vm.prank(owner);
        vault.revokeMandate(id);
        vm.prank(owner);
        vm.expectRevert(MandateVault.MandateInactive.selector);
        vault.approveRequest(req);
    }

    // ---------------------------------------------------------------
    // Revocation, expiry, rotation
    // ---------------------------------------------------------------

    function test_revoked_mandate_cannot_pay() public {
        uint256 id = _mandate();
        vm.prank(owner);
        vault.revokeMandate(id);
        vm.prank(agent);
        vm.expectRevert(MandateVault.MandateInactive.selector);
        vault.pay(id, dataApi, U / 10, _inv("after-revoke"));
    }

    function test_expired_mandate_cannot_pay() public {
        vm.startPrank(owner);
        uint256 id = vault.createMandate(agent, U / 2, U, U / 4, uint64(block.timestamp + 1 hours), true);
        vm.stopPrank();
        vm.warp(block.timestamp + 2 hours);
        vm.prank(agent);
        vm.expectRevert(MandateVault.MandateExpired.selector);
        vault.pay(id, dataApi, U / 10, _inv("late"));
    }

    function test_rotate_agent() public {
        uint256 id = _mandate();
        address newAgent = makeAddr("newAgent");
        vm.prank(owner);
        vault.rotateAgent(id, newAgent);
        vm.prank(agent);
        vm.expectRevert(MandateVault.NotAgent.selector);
        vault.pay(id, dataApi, U / 10, _inv("old-key"));
        vm.prank(newAgent);
        vault.pay(id, dataApi, U / 10, _inv("new-key"));
        assertEq(token.balanceOf(dataApi), U / 10);
    }

    function test_update_caps() public {
        uint256 id = _mandate();
        vm.prank(owner);
        vault.updateCaps(id, U / 10, U / 5, U / 20, 0);
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(MandateVault.PerPaymentCapExceeded.selector, U / 5, U / 10)
        );
        vault.pay(id, dataApi, U / 5, _inv("capped"));
    }

    // ---------------------------------------------------------------
    // Gasless intents (EIP-712)
    // ---------------------------------------------------------------

    function _signIntent(
        uint256 mandateId,
        address payee,
        address checkoutAddr,
        uint256 amount,
        bytes32 invoiceId,
        uint256 nonce,
        uint256 deadline
    ) internal view returns (bytes memory) {
        bytes32 digest = vault.intentDigest(mandateId, payee, checkoutAddr, amount, invoiceId, nonce, deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, digest);
        return abi.encodePacked(r, s, v);
    }

    function test_pay_with_intent_by_relayer() public {
        uint256 id = _mandate();
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signIntent(id, dataApi, address(0), U / 10, _inv("gasless-1"), 0, deadline);
        vm.prank(relayer);
        uint256 req = vault.payWithIntent(id, dataApi, address(0), U / 10, _inv("gasless-1"), deadline, sig);
        assertEq(req, 0);
        assertEq(token.balanceOf(dataApi), U / 10);
        assertEq(vault.getMandate(id).intentNonce, 1);
    }

    function test_intent_replay_rejected() public {
        uint256 id = _mandate();
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signIntent(id, dataApi, address(0), U / 10, _inv("gasless-1"), 0, deadline);
        vm.prank(relayer);
        vault.payWithIntent(id, dataApi, address(0), U / 10, _inv("gasless-1"), deadline, sig);
        vm.prank(relayer);
        vm.expectRevert(MandateVault.InvalidIntentSignature.selector);
        vault.payWithIntent(id, dataApi, address(0), U / 10, _inv("gasless-2"), deadline, sig);
    }

    function test_intent_tampered_amount_rejected() public {
        uint256 id = _mandate();
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signIntent(id, dataApi, address(0), U / 10, _inv("gasless-1"), 0, deadline);
        vm.prank(relayer);
        vm.expectRevert(MandateVault.InvalidIntentSignature.selector);
        vault.payWithIntent(id, dataApi, address(0), U / 5, _inv("gasless-1"), deadline, sig);
    }

    function test_intent_expired() public {
        uint256 id = _mandate();
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signIntent(id, dataApi, address(0), U / 10, _inv("gasless-1"), 0, deadline);
        vm.warp(block.timestamp + 2 hours);
        vm.prank(relayer);
        vm.expectRevert(MandateVault.IntentExpired.selector);
        vault.payWithIntent(id, dataApi, address(0), U / 10, _inv("gasless-1"), deadline, sig);
    }

    function test_intent_above_threshold_goes_to_approval() public {
        uint256 id = _mandate();
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signIntent(id, computeCloud, address(0), (U * 4) / 10, _inv("gpu-gasless"), 0, deadline);
        vm.prank(relayer);
        uint256 req = vault.payWithIntent(id, computeCloud, address(0), (U * 4) / 10, _inv("gpu-gasless"), deadline, sig);
        assertEq(req, 1);
        assertEq(token.balanceOf(computeCloud), 0);
        vm.prank(owner);
        vault.approveRequest(req);
        assertEq(token.balanceOf(computeCloud), (U * 4) / 10);
    }

    function test_rotation_kills_old_intents() public {
        uint256 id = _mandate();
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signIntent(id, dataApi, address(0), U / 10, _inv("old-intent"), 0, deadline);
        vm.prank(owner);
        vault.rotateAgent(id, makeAddr("newAgent"));
        vm.prank(relayer);
        vm.expectRevert(MandateVault.InvalidIntentSignature.selector);
        vault.payWithIntent(id, dataApi, address(0), U / 10, _inv("old-intent"), deadline, sig);
    }

    // ---------------------------------------------------------------
    // Checkout integration
    // ---------------------------------------------------------------

    function test_pay_checkout_order() public {
        vm.startPrank(owner);
        uint256 id = vault.createMandate(agent, U / 2, U, U / 4, 0, false);
        vault.setPayee(id, address(checkout), true);
        vm.stopPrank();

        bytes32 orderId = _inv("order-42");
        vm.prank(agent);
        uint256 req = vault.payCheckout(id, address(checkout), orderId, U / 5);
        assertEq(req, 0);
        assertTrue(checkout.isPaid(orderId));
        assertEq(token.balanceOf(merchant), U / 5);
        Checkout.Payment memory p = checkout.paymentOf(orderId);
        assertEq(p.payer, address(vault));
        assertEq(p.amount, U / 5);
    }

    function test_pay_checkout_not_allowlisted() public {
        uint256 id = _mandate(); // checkout not on the allowlist
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(MandateVault.PayeeNotAllowed.selector, address(checkout))
        );
        vault.payCheckout(id, address(checkout), _inv("order-x"), U / 5);
    }

    function test_pay_checkout_via_intent() public {
        vm.startPrank(owner);
        uint256 id = vault.createMandate(agent, U / 2, U, U / 4, 0, false);
        vault.setPayee(id, address(checkout), true);
        vm.stopPrank();

        bytes32 orderId = _inv("order-gasless");
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signIntent(id, address(checkout), address(checkout), U / 5, orderId, 0, deadline);
        vm.prank(relayer);
        vault.payWithIntent(id, address(checkout), address(checkout), U / 5, orderId, deadline, sig);
        assertTrue(checkout.isPaid(orderId));
        assertEq(token.balanceOf(merchant), U / 5);
    }

    // ---------------------------------------------------------------
    // Multi-owner isolation
    // ---------------------------------------------------------------

    function test_mandates_draw_only_from_own_owner() public {
        uint256 id = _mandate();
        address owner2 = makeAddr("owner2");
        address agent2 = makeAddr("agent2");
        token.mint(owner2, 5 * U);
        vm.startPrank(owner2);
        token.approve(address(vault), type(uint256).max);
        vault.deposit(5 * U);
        uint256 id2 = vault.createMandate(agent2, U, U, type(uint256).max, 0, true);
        vm.stopPrank();

        vm.prank(agent2);
        vault.pay(id2, dataApi, U, _inv("owner2-pay"));
        assertEq(vault.balances(owner2), 4 * U);
        assertEq(vault.balances(owner), 10 * U);

        // Owner2 cannot touch owner1's mandate.
        vm.prank(owner2);
        vm.expectRevert(MandateVault.NotMandateOwner.selector);
        vault.revokeMandate(id);
    }
}
