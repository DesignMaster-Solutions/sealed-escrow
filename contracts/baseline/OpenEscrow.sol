// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Cost baseline only: the same job flow as SealedEscrow with plaintext amounts,
///         so anyone on-chain reads share and fee. Not part of the product.
contract OpenEscrow {
    enum State {
        None,
        Open,
        Delivered,
        Released,
        Refunded
    }

    struct Job {
        address client;
        address freelancer;
        address agency;
        uint64 deadline;
        uint64 reviewWindow;
        uint64 deliveredAt;
        State state;
        string deliveryLink;
        uint64 freelancerShare;
        uint64 agencyFee;
    }

    IERC20 public immutable token;
    uint256 public jobCount;
    mapping(uint256 => Job) private _jobs;

    constructor(IERC20 token_) {
        token = token_;
    }

    function open(
        address freelancer,
        address agency,
        uint64 deadline,
        uint64 reviewWindow,
        uint64 share,
        uint64 fee
    ) external returns (uint256 id) {
        require(freelancer != address(0) && agency != address(0), "zero address");
        require(deadline > block.timestamp, "deadline in the past");
        require(reviewWindow > 0, "no review window");
        require(token.transferFrom(msg.sender, address(this), uint256(share) + fee), "transfer failed");
        id = ++jobCount;
        Job storage job = _jobs[id];
        job.client = msg.sender;
        job.freelancer = freelancer;
        job.agency = agency;
        job.deadline = deadline;
        job.reviewWindow = reviewWindow;
        job.state = State.Open;
        job.freelancerShare = share;
        job.agencyFee = fee;
    }

    function deliver(uint256 id, string calldata link) external {
        Job storage job = _jobs[id];
        require(msg.sender == job.freelancer, "not freelancer");
        require(job.state == State.Open, "not open");
        require(block.timestamp <= job.deadline, "past deadline");
        job.state = State.Delivered;
        job.deliveredAt = uint64(block.timestamp);
        job.deliveryLink = link;
    }

    function release(uint256 id) external {
        Job storage job = _jobs[id];
        require(msg.sender == job.client, "not client");
        require(job.state == State.Delivered, "not delivered");
        job.state = State.Released;
        require(token.transfer(job.freelancer, job.freelancerShare), "transfer failed");
        require(token.transfer(job.agency, job.agencyFee), "transfer failed");
    }

    function refund(uint256 id) external {
        Job storage job = _jobs[id];
        require(msg.sender == job.client, "not client");
        require(job.state == State.Open, "not open");
        require(block.timestamp > job.deadline, "deadline not reached");
        job.state = State.Refunded;
        require(token.transfer(job.client, uint256(job.freelancerShare) + job.agencyFee), "transfer failed");
    }
}

/// @notice Plain 6-decimal stablecoin for the baseline.
contract PlainUSDMock is ERC20 {
    constructor() ERC20("Plain USD", "pUSD") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
