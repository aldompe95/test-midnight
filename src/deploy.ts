/**
 * Deployment script for the Midnight private token contract.
 *
 * Usage:
 *   npm run deploy
 *
 * On first run: a new wallet seed is generated and printed — save it.
 * Set WALLET_SEED in your environment to reuse an existing wallet.
 * Set TOKEN_NAME, TOKEN_SYMBOL, TOKEN_DECIMALS to customise the token.
 *
 * Pre-requisite: the local proof server must be running on port 6300.
 *   docker run -p 6300:6300 ghcr.io/midnightntwrk/proof-server:latest \
 *              -- midnight-proof-server --network preprod
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Buffer } from 'buffer';
import * as Rx from 'rxjs';
import { WebSocket } from 'ws';

import * as ledger from '@midnight-ntwrk/ledger-v8';
import { unshieldedToken } from '@midnight-ntwrk/ledger-v8';
import { deployContract } from '@midnight-ntwrk/midnight-js/contracts';
import { httpClientProofProvider } from '@midnight-ntwrk/midnight-js-http-client-proof-provider';
import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider';
import { levelPrivateStateProvider } from '@midnight-ntwrk/midnight-js-level-private-state-provider';
import { NodeZkConfigProvider } from '@midnight-ntwrk/midnight-js-node-zk-config-provider';
import { setNetworkId } from '@midnight-ntwrk/midnight-js/network-id';
import type { MidnightProvider, WalletProvider } from '@midnight-ntwrk/midnight-js/types';
import { CompiledContract } from '@midnight-ntwrk/compact-js';
import {
  MidnightBech32m,
  ShieldedAddress,
  ShieldedCoinPublicKey,
  ShieldedEncryptionPublicKey,
} from '@midnight-ntwrk/wallet-sdk-address-format';
import { DustWallet } from '@midnight-ntwrk/wallet-sdk-dust-wallet';
import { HDWallet, Roles, generateRandomSeed } from '@midnight-ntwrk/wallet-sdk-hd';
import { ShieldedWallet } from '@midnight-ntwrk/wallet-sdk-shielded';
import {
  createKeystore,
  InMemoryTransactionHistoryStorage,
  PublicKey,
  UnshieldedWallet,
  type UnshieldedKeystore,
} from '@midnight-ntwrk/wallet-sdk-unshielded-wallet';
import { WalletFacade } from '@midnight-ntwrk/wallet-sdk-facade';

// ── Types from our generated contract ────────────────────────────────────────
import type { Witnesses } from '../contracts/private-token/managed/private_token/contract/index.js';

// ── Bootstrapping ─────────────────────────────────────────────────────────────
// @ts-expect-error: needed for GraphQL WebSocket subscriptions in Node.js
globalThis.WebSocket = WebSocket;

setNetworkId('preview');

// ── Config ────────────────────────────────────────────────────────────────────
const INDEXER    = 'https://indexer.preview.midnight.network/api/v3/graphql';
const INDEXER_WS = 'wss://indexer.preview.midnight.network/api/v3/graphql/ws';
const NODE       = 'https://rpc.preview.midnight.network';
const PROOF_SERVER = process.env.PROOF_SERVER ?? 'http://127.0.0.1:6300';

const TOKEN_NAME     = process.env.TOKEN_NAME     ?? 'Midnight Token';
const TOKEN_SYMBOL   = process.env.TOKEN_SYMBOL   ?? 'MNTT';
const TOKEN_DECIMALS = BigInt(process.env.TOKEN_DECIMALS ?? '18');

// Domain separator — uniquely identifies this token type alongside the contract address.
// 32 bytes, right-padded with zeros.
const DOMAIN_SEP = new Uint8Array(32);
const domainStr  = 'midnight:priv-token:v1';
DOMAIN_SEP.set(new TextEncoder().encode(domainStr).slice(0, 32));

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ZK_CONFIG_PATH = path.resolve(__dirname, '..', 'contracts', 'private-token', 'managed', 'private_token');

// ── Private state ─────────────────────────────────────────────────────────────
// Stores the mint authority's secret key off-chain.
export type PrivateTokenPrivateState = {
  mintAuthoritySecretKey: Uint8Array;
};

export const PRIVATE_STATE_ID = 'private-token-state';

// ── Witnesses ─────────────────────────────────────────────────────────────────
// The localSecretKey witness reads the mint authority key from private state.
const makeWitnesses = (): Witnesses<PrivateTokenPrivateState> => ({
  localSecretKey(ctx) {
    return [ctx.privateState, ctx.privateState.mintAuthoritySecretKey];
  },
});

// ── Compiled contract ─────────────────────────────────────────────────────────
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const loadCompiledContract = async (): Promise<any> => {
  const { Contract } = await import(
    '../contracts/private-token/managed/private_token/contract/index.js' as string
  );
  // CompiledContract combinators use conditional 'never' generics that TypeScript
  // can't resolve for custom private state types — safe to cast at this boundary.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pipe = (cc: any, ...fns: Array<(x: any) => any>) => fns.reduce((v, f) => f(v), cc);
  return pipe(
    CompiledContract.make('private-token', Contract),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (CompiledContract.withWitnesses as any)(makeWitnesses()),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (CompiledContract.withCompiledFileAssets as any)(ZK_CONFIG_PATH),
  );
};

// ── Helpers ───────────────────────────────────────────────────────────────────
const spin = async <T>(msg: string, fn: () => Promise<T>): Promise<T> => {
  const frames = ['⠋','⠙','⠹','⠸','⠼','⠴','⠦','⠧','⠇','⠏'];
  let i = 0;
  const t = setInterval(() => process.stdout.write(`\r  ${frames[i++ % frames.length]} ${msg}`), 80);
  try {
    const r = await fn();
    clearInterval(t);
    process.stdout.write(`\r  ✓ ${msg}\n`);
    return r;
  } catch (e) {
    clearInterval(t);
    process.stdout.write(`\r  ✗ ${msg}\n`);
    throw e;
  }
};

const toHex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const fmt   = (n: bigint) => n.toLocaleString();

const DIV = '─'.repeat(62);

// ── Key derivation ────────────────────────────────────────────────────────────
const deriveKeys = (seedHex: string) => {
  const result = HDWallet.fromSeed(Buffer.from(seedHex, 'hex'));
  if (result.type !== 'seedOk') throw new Error('Bad seed');
  const derivation = result.hdWallet.selectAccount(0)
    .selectRoles([Roles.Zswap, Roles.NightExternal, Roles.Dust])
    .deriveKeysAt(0);
  if (derivation.type !== 'keysDerived') throw new Error('Key derivation failed');
  result.hdWallet.clear();
  return derivation.keys;
};

// ── Wallet setup ──────────────────────────────────────────────────────────────
interface WalletCtx {
  wallet: WalletFacade;
  shieldedSecretKeys: ledger.ZswapSecretKeys;
  dustSecretKey: ledger.DustSecretKey;
  unshieldedKeystore: UnshieldedKeystore;
  mintAuthorityKey: Uint8Array;
}

const buildWallet = async (seedHex: string): Promise<WalletCtx> => {
  const keys = deriveKeys(seedHex);
  const shieldedSecretKeys  = ledger.ZswapSecretKeys.fromSeed(keys[Roles.Zswap]);
  const dustSecretKey       = ledger.DustSecretKey.fromSeed(keys[Roles.Dust]);
  const unshieldedKeystore  = createKeystore(keys[Roles.NightExternal], 'preview');
  // Derive the mint authority key from the Zswap seed (deterministic, never leaves this machine)
  const mintAuthorityKey    = keys[Roles.Zswap].slice(0, 32);

  const cfg = {
    networkId: 'preview' as const,
    indexerClientConnection: { indexerHttpUrl: INDEXER, indexerWsUrl: INDEXER_WS },
    provingServerUrl: new URL(PROOF_SERVER),
    relayURL: new URL(NODE.replace(/^http/, 'ws')),
    txHistoryStorage: new InMemoryTransactionHistoryStorage(),
    costParameters: { additionalFeeOverhead: 300_000_000_000_000n, feeBlocksMargin: 5 },
  };

  const wallet = await WalletFacade.init({
    configuration: cfg,
    shielded:   (c) => ShieldedWallet(c).startWithSecretKeys(shieldedSecretKeys),
    unshielded: (c) => UnshieldedWallet(c).startWithPublicKey(PublicKey.fromKeyStore(unshieldedKeystore)),
    dust:       (c) => DustWallet(c).startWithSecretKey(dustSecretKey, ledger.LedgerParameters.initialParameters().dust),
  });
  await wallet.start(shieldedSecretKeys, dustSecretKey);
  return { wallet, shieldedSecretKeys, dustSecretKey, unshieldedKeystore, mintAuthorityKey };
};

// ── Wallet + Midnight providers ───────────────────────────────────────────────
const makeProviders = async (ctx: WalletCtx): Promise<WalletProvider & MidnightProvider> => {
  const state = await Rx.firstValueFrom(ctx.wallet.state().pipe(Rx.filter((s) => s.isSynced)));
  return {
    getCoinPublicKey() { return state.shielded.coinPublicKey.toHexString(); },
    getEncryptionPublicKey() { return state.shielded.encryptionPublicKey.toHexString(); },
    async balanceTx(tx, ttl?) {
      const recipe = await ctx.wallet.balanceUnboundTransaction(
        tx,
        { shieldedSecretKeys: ctx.shieldedSecretKeys, dustSecretKey: ctx.dustSecretKey },
        { ttl: ttl ?? new Date(Date.now() + 30 * 60 * 1000) },
      );
      // Sign unshielded intents manually (workaround for wallet SDK proof-marker bug)
      const sign = (p: Uint8Array) => ctx.unshieldedKeystore.signData(p);
      for (const tx of [recipe.baseTransaction, recipe.balancingTransaction]) {
        if (!tx?.intents) continue;
        for (const [seg, intent] of tx.intents) {
          const marker = tx === recipe.baseTransaction ? 'proof' : 'pre-proof';
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const cloned = ledger.Intent.deserialize<any, any, any>(
            'signature', marker, 'pre-binding', intent.serialize(),
          );
          const sig = sign(cloned.signatureData(seg));
          if (cloned.fallibleUnshieldedOffer)
            cloned.fallibleUnshieldedOffer = cloned.fallibleUnshieldedOffer.addSignatures(
              cloned.fallibleUnshieldedOffer.inputs.map((_: unknown, i: number) => cloned.fallibleUnshieldedOffer!.signatures.at(i) ?? sig),
            );
          if (cloned.guaranteedUnshieldedOffer)
            cloned.guaranteedUnshieldedOffer = cloned.guaranteedUnshieldedOffer.addSignatures(
              cloned.guaranteedUnshieldedOffer.inputs.map((_: unknown, i: number) => cloned.guaranteedUnshieldedOffer!.signatures.at(i) ?? sig),
            );
          tx.intents.set(seg, cloned);
        }
      }
      return ctx.wallet.finalizeRecipe(recipe);
    },
    submitTx(tx) { return ctx.wallet.submitTransaction(tx) as any; },
  };
};

// ── Dust registration ─────────────────────────────────────────────────────────
const ensureDust = async (ctx: WalletCtx) => {
  const state = await Rx.firstValueFrom(ctx.wallet.state().pipe(Rx.filter((s) => s.isSynced)));
  if (state.dust.balance(new Date()) > 0n) {
    console.log(`  ✓ Dust available (${fmt(state.dust.balance(new Date()))} DUST)`);
    return;
  }
  const unregistered = state.unshielded.availableCoins.filter((c: any) => !c.meta?.registeredForDustGeneration);
  if (unregistered.length > 0) {
    await spin(`Registering ${unregistered.length} NIGHT UTXO(s) for dust generation`, async () => {
      const recipe = await ctx.wallet.registerNightUtxosForDustGeneration(
        unregistered, ctx.unshieldedKeystore.getPublicKey(),
        (p) => ctx.unshieldedKeystore.signData(p),
      );
      await ctx.wallet.submitTransaction(await ctx.wallet.finalizeRecipe(recipe));
    });
  }
  await spin('Waiting for dust tokens', () =>
    Rx.firstValueFrom(ctx.wallet.state().pipe(
      Rx.throttleTime(5_000),
      Rx.filter((s) => s.isSynced && s.dust.balance(new Date()) > 0n),
    )),
  );
};

// ── Main ──────────────────────────────────────────────────────────────────────
const main = async () => {
  // 1. Seed
  const seedHex = process.env.WALLET_SEED ?? toHex(generateRandomSeed());
  const isNew   = !process.env.WALLET_SEED;
  console.log(`\n${DIV}`);
  if (isNew) {
    console.log('  ⚠  New wallet — save your seed before continuing');
    console.log(`${DIV}\n  ${seedHex}\n${DIV}`);
  } else {
    console.log('  Restoring wallet from WALLET_SEED');
    console.log(DIV);
  }

  // 2. Build wallet
  const ctx = await spin('Building wallet', () => buildWallet(seedHex));

  // 3. Show address so user can fund
  console.log(`\n${DIV}`);
  console.log('  Unshielded address (send tNight here):');
  console.log(`  ${ctx.unshieldedKeystore.getBech32Address()}`);
  console.log(`  Faucet: https://faucet.preview.midnight.network/`);
  console.log(DIV);

  // 4. Sync
  await spin('Syncing with network', () =>
    Rx.firstValueFrom(ctx.wallet.state().pipe(Rx.filter((s) => s.isSynced))),
  );

  // 5. Check / wait for funds
  let syncedState = await Rx.firstValueFrom(ctx.wallet.state().pipe(Rx.filter((s) => s.isSynced)));
  let balance = syncedState.unshielded.balances[unshieldedToken().raw] ?? 0n;
  if (balance === 0n) {
    console.log('  Wallet balance is zero — waiting for funds (fund via faucet if not already done)…');
    syncedState = await spin('Waiting for tNight balance', () =>
      Rx.firstValueFrom(ctx.wallet.state().pipe(
        Rx.throttleTime(10_000),
        Rx.filter((s) => s.isSynced && ((s.unshielded.balances[unshieldedToken().raw] ?? 0n) > 0n)),
      )),
    );
    balance = syncedState.unshielded.balances[unshieldedToken().raw] ?? 0n;
  }
  console.log(`  Balance: ${fmt(balance)} tNight`);

  // 6. Ensure DUST for fees
  await ensureDust(ctx);

  // 7. Compile contract
  const compiledContract = await spin('Loading compiled contract', loadCompiledContract);

  // 8. Configure providers
  const walletAndMidnightProvider = await spin('Configuring providers', () => makeProviders(ctx));
  const accountId       = walletAndMidnightProvider.getCoinPublicKey();
  const storagePassword = `${Buffer.from(accountId, 'hex').toString('base64')}!`;
  const zkConfigProvider = new NodeZkConfigProvider(ZK_CONFIG_PATH);
  const providers = {
    privateStateProvider: levelPrivateStateProvider({
      privateStateStoreName: 'private-token-state',
      accountId,
      privateStoragePasswordProvider: () => storagePassword,
    }),
    publicDataProvider:   indexerPublicDataProvider(INDEXER, INDEXER_WS),
    zkConfigProvider,
    proofProvider:        httpClientProofProvider(PROOF_SERVER, zkConfigProvider),
    walletProvider:       walletAndMidnightProvider,
    midnightProvider:     walletAndMidnightProvider,
  };

  // 9. Deploy contract
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const deployed: any = await spin('Deploying contract (generating ZK proof…)', () =>
    (deployContract as any)(providers, {
      compiledContract,
      privateStateId: PRIVATE_STATE_ID,
      initialPrivateState: { mintAuthoritySecretKey: ctx.mintAuthorityKey } as PrivateTokenPrivateState,
    }),
  );
  const contractAddress = deployed.deployTxData.public.contractAddress;

  // 10. Initialize token
  await spin(`Initializing token "${TOKEN_NAME}" (${TOKEN_SYMBOL})`, () =>
    deployed.callTx.initialize(TOKEN_NAME, TOKEN_SYMBOL, TOKEN_DECIMALS, DOMAIN_SEP),
  );

  // 11. Show shielded address for minting
  const finalState = await Rx.firstValueFrom(ctx.wallet.state().pipe(Rx.filter((s) => s.isSynced)));
  const coinPubKey = ShieldedCoinPublicKey.fromHexString(finalState.shielded.coinPublicKey.toHexString());
  const encPubKey  = ShieldedEncryptionPublicKey.fromHexString(finalState.shielded.encryptionPublicKey.toHexString());
  const shieldedAddr = MidnightBech32m.encode('preview', new ShieldedAddress(coinPubKey, encPubKey)).toString();

  console.log(`\n${DIV}`);
  console.log('  ✓ Private token deployed and initialized');
  console.log(DIV);
  console.log(`  Contract address : ${contractAddress}`);
  console.log(`  Token            : ${TOKEN_NAME} (${TOKEN_SYMBOL})`);
  console.log(`  Decimals         : ${TOKEN_DECIMALS}`);
  console.log(`  Shielded address : ${shieldedAddr}`);
  console.log(DIV);
  console.log('  Save this in .env for future sessions:');
  console.log(`  WALLET_SEED=${seedHex}`);
  console.log(`  CONTRACT_ADDRESS=${contractAddress}`);
  console.log(DIV);

  // Write deployment info to disk
  const fs = await import('node:fs');
  const deployment = { contractAddress, tokenName: TOKEN_NAME, tokenSymbol: TOKEN_SYMBOL, tokenDecimals: Number(TOKEN_DECIMALS), network: 'preview', deployedAt: new Date().toISOString() };
  fs.writeFileSync('deployment.json', JSON.stringify(deployment, null, 2));
  console.log('\n  Deployment info written to deployment.json');

  await ctx.wallet.stop();
  process.exit(0);
};

main().catch((err) => {
  console.error('\n✗ Deployment failed:', err);
  process.exit(1);
});
