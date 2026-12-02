// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MandateVault} from "../src/MandateVault.sol";
import {Checkout} from "../src/Checkout.sol";
import {MockUSD8} from "../src/MockUSD8.sol";

/// @notice Deploys MandateVault plus a demo merchant Checkout.
///   - Aevum testnet (44005) and the local fork (440050): real tUSD8.
///   - Local anvil (31337): deploys MockUSD8 and mints to the deployer.
///   MERCHANT (optional env) receives Checkout payments; defaults to deployer.
///
///   forge script script/Deploy.s.sol --rpc-url aevum --broadcast --legacy --account <keystore>
contract Deploy is Script {
    address constant AEVUM_TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;

    function run() external returns (MandateVault vault, Checkout checkout, address token) {
        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        address merchant = vm.envOr("MERCHANT", deployer);

        if (AEVUM_TUSD8.code.length > 0) {
            token = AEVUM_TUSD8;
        } else {
            require(block.chainid == 31337, "tUSD8 not found on this chain. Aevum testnet is 44005.");
            MockUSD8 mock = new MockUSD8();
            mock.mint(deployer, 1_000e6);
            token = address(mock);
        }

        vault = new MandateVault(IERC20(token));
        checkout = new Checkout(IERC20(token), merchant);
        vm.stopBroadcast();

        console.log("MandateVault:", address(vault));
        console.log("Checkout:    ", address(checkout));
        console.log("Token:       ", token);
        console.log("Merchant:    ", merchant);
        console.log("Deployer:    ", deployer);
        console.log("Deploy block:", block.number);
    }
}
