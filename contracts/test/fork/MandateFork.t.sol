// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MandateVault} from "../../src/MandateVault.sol";
import {Checkout} from "../../src/Checkout.sol";

/// @notice MandateVault against the REAL tUSD8 on a local fork of Aevum
///         testnet. No funds needed: `deal` writes balances into the fork.
///         Run: forge test --match-path 'test/fork/*' --fork-url aevum
contract MandateForkTest is Test {
    IERC20 constant TUSD8 = IERC20(0x456569838f1d43009A91ebA4263147Afd7233483);
    uint256 constant U = 1e6;

    MandateVault vault;
    Checkout checkout;
    address owner = makeAddr("owner");
    address merchant = makeAddr("merchant");
    address dataApi = makeAddr("dataApi");
    uint256 agentKey = 0xA6E17;
    address agent;

    function setUp() public {
        assertEq(block.chainid, 44005, "run with --fork-url aevum");
        agent = vm.addr(agentKey);
        vault = new MandateVault(TUSD8);
        checkout = new Checkout(TUSD8, merchant);
        deal(address(TUSD8), owner, 10 * U);
        vm.startPrank(owner);
        TUSD8.approve(address(vault), type(uint256).max);
        vault.deposit(5 * U);
        vm.stopPrank();
    }

    function test_fork_agent_pays_real_tusd8() public {
        vm.startPrank(owner);
        uint256 id = vault.createMandate(agent, U / 2, U, U / 4, 0, false);
        vault.setPayee(id, dataApi, true);
        vm.stopPrank();

        vm.prank(agent);
        vault.pay(id, dataApi, U / 10, keccak256("fork-inv-1"));
        assertEq(TUSD8.balanceOf(dataApi), U / 10);
        assertEq(TUSD8.balanceOf(address(vault)), 5 * U - U / 10);
    }

    function test_fork_gasless_intent_and_approval() public {
        vm.startPrank(owner);
        uint256 id = vault.createMandate(agent, U / 2, U, U / 4, 0, false);
        vault.setPayee(id, dataApi, true);
        vm.stopPrank();

        uint256 deadline = block.timestamp + 1 hours;
        bytes32 digest =
            vault.intentDigest(id, dataApi, address(0), (U * 4) / 10, keccak256("fork-gpu"), 0, deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, digest);

        vm.prank(makeAddr("relayer"));
        uint256 req = vault.payWithIntent(
            id, dataApi, address(0), (U * 4) / 10, keccak256("fork-gpu"), deadline, abi.encodePacked(r, s, v)
        );
        assertEq(req, 1);
        assertEq(TUSD8.balanceOf(dataApi), 0);

        vm.prank(owner);
        vault.approveRequest(req);
        assertEq(TUSD8.balanceOf(dataApi), (U * 4) / 10);
    }

    function test_fork_agent_pays_checkout_order() public {
        vm.startPrank(owner);
        uint256 id = vault.createMandate(agent, U / 2, U, U / 4, 0, false);
        vault.setPayee(id, address(checkout), true);
        vm.stopPrank();

        bytes32 orderId = keccak256("fork-order-1");
        vm.prank(agent);
        vault.payCheckout(id, address(checkout), orderId, U / 5);
        assertTrue(checkout.isPaid(orderId));
        assertEq(TUSD8.balanceOf(merchant), U / 5);
    }
}
