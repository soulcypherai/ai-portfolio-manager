import { createPublicClient, createWalletClient, custom } from "viem";
import { base, baseSepolia } from "viem/chains";

const isDev = import.meta.env.VITE_ENVIRONMENT === "development";
const targetChain = isDev ? baseSepolia : base;

export const getPublicClient = (chain = targetChain) => {
  return createPublicClient({
    chain,
    transport: custom(window.ethereum!),
  });
};

export const getWalletClient = async (chain = targetChain) => {
  return createWalletClient({
    chain,
    transport: custom(window.ethereum!),
  });
};
