import { readFile } from "node:fs/promises";
import { getAddress, id, ZeroAddress } from "ethers";
import { network } from "hardhat";

function publicAddress(variable: string): string {
  const value = process.env[variable]?.trim();
  if (!value) throw new Error(`Set ${variable} to the institution's public wallet address.`);
  return getAddress(value);
}

const { ethers, networkName, networkConfig } = await network.create();
const isSepolia = networkName === "sepolia" && networkConfig.type === "http";
const isRehearsal = networkName === "default" && networkConfig.type === "edr-simulated";
if (!isSepolia && !isRehearsal) throw new Error("Choose the default local network or Sepolia.");
const { chainId } = await ethers.provider.getNetwork();
if (isSepolia && chainId !== 11155111n) throw new Error("The RPC endpoint is not on Ethereum Sepolia.");

const signers = await ethers.getSigners();
if (signers.length < (isSepolia ? 1 : 4)) throw new Error("The network is missing a required signer.");
const platform = signers[0];
const dealerA = isSepolia ? publicAddress("DEALER_A_ADDRESS") : getAddress(signers[1].address);
const dealerB = isSepolia ? publicAddress("DEALER_B_ADDRESS") : getAddress(signers[2].address);
const custodian = isSepolia ? publicAddress("CUSTODIAN_ADDRESS") : getAddress(signers[3].address);
const roles = [getAddress(platform.address), dealerA, dealerB, custodian];
if (roles.includes(ZeroAddress) || new Set(roles).size !== roles.length) {
  throw new Error("The platform, two dealers and custodian require four distinct, nonzero addresses.");
}

const ruleText = await readFile(new URL("../rules/v1.txt", import.meta.url), "utf8");
const ruleHash = id(ruleText.replace(/\r\n?/g, "\n"));
const verifier = await ethers.deployContract("RedemptionVerifier", [dealerA, dealerB, custodian, ruleHash], platform);
const tx = verifier.deploymentTransaction();
if (!tx) throw new Error("No deployment transaction was returned.");
const address = await verifier.getAddress();
console.log(`Network ${networkName} (chain ${chainId})`);
if (isRehearsal) console.log("Local rehearsal. This in-memory network ends when the script exits.");
console.log(`Deployment transaction ${tx.hash}`);
console.log(`Contract address ${address}`);
if (isSepolia) {
  console.log(`https://sepolia.etherscan.io/tx/${tx.hash}`);
  console.log(`https://sepolia.etherscan.io/address/${address}`);
}

const receipt = await tx.wait();
if (receipt?.status !== 1 || (await ethers.provider.getCode(address)) === "0x") {
  throw new Error("Deployment could not be confirmed. Check the transaction hash before retrying.");
}
const registered = await Promise.all([verifier.platform(), verifier.dealerA(), verifier.dealerB(), verifier.custodian()]);
if (registered.some((role, index) => getAddress(role) !== roles[index]) || (await verifier.ruleHash()) !== ruleHash) {
  throw new Error("Deployed roles or rule digest do not match the requested setup.");
}
console.log(`Confirmed block ${receipt.blockNumber}. Four wallet roles and rule digest ${ruleHash} verified.`);
