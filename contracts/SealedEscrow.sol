// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, externalEuint64, ebool} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @notice The ERC-7984 calls the escrow needs from the confidential stablecoin.
interface IConfidentialToken {
    function confidentialTransfer(address to, euint64 amount) external returns (euint64);
    function confidentialTransferFrom(address from, address to, euint64 amount) external returns (euint64);
}

/// @title Sealed Escrow: job escrow whose amounts stay encrypted.
/// @notice State, deadlines, delivery link and addresses are public (the rules need them);
///         the freelancer share and the agency fee are euint64 handles. The contract never
///         decrypts: every money path uses FHE.select, so a short deposit leaks nothing.
contract SealedEscrow is ZamaBscConfig {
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
        euint64 freelancerShare;
        euint64 agencyFee;
    }

    IConfidentialToken public immutable token;
    uint256 public jobCount;
    mapping(uint256 => Job) private _jobs;

    event JobOpened(uint256 indexed id, address indexed client, address indexed freelancer, address agency);
    event Delivered(uint256 indexed id, string link);
    event Released(uint256 indexed id, address by);
    event Refunded(uint256 indexed id);

    constructor(IConfidentialToken token_) {
        token = token_;
    }

    /// @notice Client deposits share + fee. The client must have set this contract as operator on the token.
    function open(
        address freelancer,
        address agency,
        uint64 deadline,
        uint64 reviewWindow,
        externalEuint64 encShare,
        bytes calldata shareProof,
        externalEuint64 encFee,
        bytes calldata feeProof
    ) external returns (uint256 id) {
        require(freelancer != address(0) && agency != address(0), "zero address");
        require(deadline > block.timestamp, "deadline in the past");
        require(reviewWindow > 0, "no review window");

        euint64 share = FHE.fromExternal(encShare, shareProof);
        euint64 fee = FHE.fromExternal(encFee, feeProof);
        euint64 total = FHE.add(share, fee);
        // A wrapped sum would let the payout exceed the deposit: treat it as a failed deposit.
        ebool noWrap = FHE.ge(total, share);
        total = FHE.select(noWrap, total, FHE.asEuint64(0));

        FHE.allowTransient(total, address(token));
        euint64 moved = token.confidentialTransferFrom(msg.sender, address(this), total);
        ebool funded = FHE.and(noWrap, FHE.eq(moved, total));
        // Funding failure (low balance, wrap) zeroes both sides and must return what moved.
        share = FHE.select(funded, share, FHE.asEuint64(0));
        fee = FHE.select(funded, fee, FHE.asEuint64(0));
        euint64 leftover = FHE.sub(moved, FHE.add(share, fee));
        FHE.allowTransient(leftover, address(token));
        token.confidentialTransfer(msg.sender, leftover);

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

        FHE.allowThis(share);
        FHE.allowThis(fee);
        FHE.allow(share, msg.sender);
        FHE.allow(fee, msg.sender);
        FHE.allow(share, freelancer); // each payee sees only its own line
        FHE.allow(fee, agency);
        emit JobOpened(id, msg.sender, freelancer, agency);
    }

    function deliver(uint256 id, string calldata link) external {
        Job storage job = _jobs[id];
        require(msg.sender == job.freelancer, "not freelancer");
        require(job.state == State.Open, "not open");
        require(block.timestamp <= job.deadline, "past deadline");
        job.state = State.Delivered;
        job.deliveredAt = uint64(block.timestamp);
        job.deliveryLink = link;
        emit Delivered(id, link);
    }

    /// @notice Client accepts the delivery.
    function release(uint256 id) external {
        Job storage job = _jobs[id];
        require(msg.sender == job.client, "not client");
        require(job.state == State.Delivered, "not delivered");
        _payOut(id, job);
    }

    /// @notice Freelancer collects after the client stayed silent for the whole review window.
    function claim(uint256 id) external {
        Job storage job = _jobs[id];
        require(msg.sender == job.freelancer, "not freelancer");
        require(job.state == State.Delivered, "not delivered");
        require(block.timestamp >= job.deliveredAt + job.reviewWindow, "review window open");
        _payOut(id, job);
    }

    /// @notice Client takes the money back when nothing was delivered by the deadline.
    function refund(uint256 id) external {
        Job storage job = _jobs[id];
        require(msg.sender == job.client, "not client");
        require(job.state == State.Open, "not open");
        require(block.timestamp > job.deadline, "deadline not reached");
        job.state = State.Refunded;
        euint64 total = FHE.add(job.freelancerShare, job.agencyFee);
        FHE.allowTransient(total, address(token));
        token.confidentialTransfer(job.client, total);
        emit Refunded(id);
    }

    function _payOut(uint256 id, Job storage job) private {
        job.state = State.Released;
        FHE.allowTransient(job.freelancerShare, address(token));
        token.confidentialTransfer(job.freelancer, job.freelancerShare);
        FHE.allowTransient(job.agencyFee, address(token));
        token.confidentialTransfer(job.agency, job.agencyFee);
        emit Released(id, msg.sender);
    }

    function getJob(
        uint256 id
    )
        external
        view
        returns (
            address client,
            address freelancer,
            address agency,
            uint64 deadline,
            uint64 reviewWindow,
            uint64 deliveredAt,
            State state,
            string memory deliveryLink
        )
    {
        Job storage j = _jobs[id];
        return (j.client, j.freelancer, j.agency, j.deadline, j.reviewWindow, j.deliveredAt, j.state, j.deliveryLink);
    }

    function encryptedAmounts(uint256 id) external view returns (euint64 freelancerShare, euint64 agencyFee) {
        return (_jobs[id].freelancerShare, _jobs[id].agencyFee);
    }
}
