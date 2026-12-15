// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, ebool} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title Test stand-in for a confidential stablecoin (cUSDT).
/// @notice Exposes the ERC-7984 calls Sealed Escrow uses (operator, confidentialTransfer,
///         confidentialTransferFrom with an euint64 handle). A transfer above the balance moves 0,
///         like ERC-7984, so a failed transfer never reveals the amount.
/// shortcut: open mint and no events/metadata; replace with the real cUSDT (ERC-7984) on BSC testnet.
contract ConfidentialUSDMock is ZamaBscConfig {
    mapping(address => euint64) private _balances;
    mapping(address => mapping(address => uint48)) private _operators;

    function mint(address to, uint64 amount) external {
        euint64 newBalance = FHE.add(_balances[to], FHE.asEuint64(amount));
        _balances[to] = newBalance;
        FHE.allowThis(newBalance);
        FHE.allow(newBalance, to);
    }

    function confidentialBalanceOf(address account) external view returns (euint64) {
        return _balances[account];
    }

    function setOperator(address operator, uint48 until) external {
        _operators[msg.sender][operator] = until;
    }

    function isOperator(address holder, address spender) public view returns (bool) {
        return holder == spender || block.timestamp <= _operators[holder][spender];
    }

    function confidentialTransfer(address to, euint64 amount) external returns (euint64) {
        require(FHE.isSenderAllowed(amount), "amount not allowed");
        return _move(msg.sender, to, amount);
    }

    function confidentialTransferFrom(address from, address to, euint64 amount) external returns (euint64) {
        require(isOperator(from, msg.sender), "not operator");
        require(FHE.isSenderAllowed(amount), "amount not allowed");
        return _move(from, to, amount);
    }

    function _move(address from, address to, euint64 amount) private returns (euint64 sent) {
        ebool enough = FHE.le(amount, _balances[from]);
        sent = FHE.select(enough, amount, FHE.asEuint64(0));
        _balances[from] = FHE.sub(_balances[from], sent);
        _balances[to] = FHE.add(_balances[to], sent);
        FHE.allowThis(_balances[from]);
        FHE.allow(_balances[from], from);
        FHE.allowThis(_balances[to]);
        FHE.allow(_balances[to], to);
        FHE.allowThis(sent);
        FHE.allow(sent, msg.sender);
    }
}
