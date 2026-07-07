/**
 * Mint tokens to a recipient's shielded wallet.
 *
 * Usage:
 *   npm run mint -- --to <shielded-address> --amount <number>
 *
 * Example:
 *   npm run mint -- \
 *     --to mn_shield-addr_preview1q9ea0... \
 *     --amount 1000
 *
 * Reads WALLET_SEED and CONTRACT_ADDRESS from the environment (or .env).
 * Pre-requisite: proof server running on port 6300.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Buffer } from 'buffer';
import * as Rx from 'rxjs';
import { WebSocket } from 'ws';

import * as ledger from '@midnight-ntwrk/ledger-v8';
import { findDeployedContract, withContractScopedTransaction } from '@midnight-ntwrk/midnight-js/contracts';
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
import { HDWallet, Roles } from '@midnight-ntwrk/wallet-sdk-hd';
import { ShieldedWallet } from '@midnight-ntwrk/wallet-sdk-shielded';
import {
  createKeystore,
  InMemoryTransactionHistoryStorage,
  PublicKey,
  UnshieldedWallet,
  type UnshieldedKeystore,
} from '@midnight-ntwrk/wallet-sdk-unshielded-wallet';
import { WalletFacade } from '@midnight-ntwrk/wallet-sdk-facade';

import type { Witnesses } from '../contracts/private-token/managed/private_token/contract/index.js';

// @ts-expect-error: Node.js WebSocket shim for GraphQL subscriptions
globalThis.WebSocket = WebSocket;

setNetworkId('preview');

// ── Config ────────────────────────────────────────────────────────────────────
const INDEXER      = 'https://indexer.preview.midnight.network/api/v3/graphql';
const INDEXER_WS   = 'wss://indexer.preview.midnight.network/api/v3/graphql/ws';
const NODE         = 'https://rpc.preview.midnight.network';
const PROOF_SERVER = process.env.PROOF_SERVER ?? 'http://127.0.0.1:6300';

const __dirname      = path.dirname(fileURLToPath(import.meta.url));
const ZK_CONFIG_PATH = path.resolve(__dirname, '..', 'contracts', 'private-token', 'managed', 'private_token');

export type PrivateTokenPrivateState = { mintAuthoritySecretKey: Uint8Array };
const PRIVATE_STATE_ID = 'private-token-state';

// ── CLI args ─────────────────────────────────────────────────────────────────
const parseArgs = (): { to?: string; pubkey?: string; enckey?: string; amount: bigint } => {
  const args = process.argv.slice(2);
  const get  = (flag: string) => { const i = args.indexOf(flag); return i !== -1 ? args[i + 1] : undefined; };
  const to     = get('--to')     ?? process.env.RECIPIENT;
  const pubkey = get('--pubkey') ?? process.env.PUBKEY;
  const enckey = get('--enckey') ?? process.env.ENCKEY;
  const amount = get('--amount') ?? process.env.AMOUNT;
  if (!to && !pubkey) { console.error('Missing --to <shielded-address> or --pubkey <hex>'); process.exit(1); }
  if (!amount)        { console.error('Missing --amount <number>');                         process.exit(1); }
  return { to, pubkey, enckey, amount: BigInt(amount) };
};

// ── Helpers ───────────────────────────────────────────────────────────────────
const spin = async <T>(msg: string, fn: () => Promise<T>): Promise<T> => {
  const frames = ['⠋','⠙','⠹','⠸','⠼','⠴','⠦','⠧','⠇','⠏'];
  let i = 0;
  const t = setInterval(() => process.stdout.write(`\r  ${frames[i++ % frames.length]} ${msg}`), 80);
  try   { const r = await fn(); clearInterval(t); process.stdout.write(`\r  ✓ ${msg}\n`); return r; }
  catch (e)                    { clearInterval(t); process.stdout.write(`\r  ✗ ${msg}\n`); throw e; }
};

const toHex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const DIV   = '─'.repeat(62);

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

// ── Wallet setup (reused from deploy.ts) ──────────────────────────────────────
interface WalletCtx {
  wallet: WalletFacade;
  shieldedSecretKeys: ledger.ZswapSecretKeys;
  dustSecretKey: ledger.DustSecretKey;
  unshieldedKeystore: UnshieldedKeystore;
  mintAuthorityKey: Uint8Array;
}

const buildWallet = async (seedHex: string): Promise<WalletCtx> => {
  const keys = deriveKeys(seedHex);
  const shieldedSecretKeys = ledger.ZswapSecretKeys.fromSeed(keys[Roles.Zswap]);
  const dustSecretKey      = ledger.DustSecretKey.fromSeed(keys[Roles.Dust]);
  const unshieldedKeystore = createKeystore(keys[Roles.NightExternal], 'preview');
  const mintAuthorityKey   = keys[Roles.Zswap].slice(0, 32);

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

// ── Providers ─────────────────────────────────────────────────────────────────
const makeProviders = async (ctx: WalletCtx): Promise<WalletProvider & MidnightProvider> => {
  const state = await Rx.firstValueFrom(ctx.wallet.state().pipe(Rx.filter((s) => s.isSynced)));
  return {
    getCoinPublicKey()       { return state.shielded.coinPublicKey.toHexString(); },
    getEncryptionPublicKey() { return state.shielded.encryptionPublicKey.toHexString(); },
    async balanceTx(tx, ttl?) {
      const recipe = await ctx.wallet.balanceUnboundTransaction(
        tx,
        { shieldedSecretKeys: ctx.shieldedSecretKeys, dustSecretKey: ctx.dustSecretKey },
        { ttl: ttl ?? new Date(Date.now() + 30 * 60 * 1000) },
      );
      const sign = (p: Uint8Array) => ctx.unshieldedKeystore.signData(p);
      for (const tx of [recipe.baseTransaction, recipe.balancingTransaction]) {
        if (!tx?.intents) continue;
        for (const [seg, intent] of tx.intents) {
          const marker = tx === recipe.baseTransaction ? 'proof' : 'pre-proof';
          const cloned = ledger.Intent.deserialize<any, any, any>('signature', marker, 'pre-binding', intent.serialize());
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

// ── Compiled contract ─────────────────────────────────────────────────────────
const loadCompiledContract = async (): Promise<any> => {
  const { Contract } = await import(
    '../contracts/private-token/managed/private_token/contract/index.js' as string
  );
  const pipe = (cc: any, ...fns: Array<(x: any) => any>) => fns.reduce((v, f) => f(v), cc);
  const makeWitnesses = (mintAuthorityKey: Uint8Array) =>
    ((): Witnesses<PrivateTokenPrivateState> => ({
      localSecretKey(ctx) { return [ctx.privateState, ctx.privateState.mintAuthoritySecretKey]; },
    }))();
  return { load: (key: Uint8Array) => pipe(
    CompiledContract.make('private-token', Contract),
    (CompiledContract.withWitnesses as any)(makeWitnesses(key)),
    (CompiledContract.withCompiledFileAssets as any)(ZK_CONFIG_PATH),
  )};
};

// ── Main ──────────────────────────────────────────────────────────────────────
const main = async () => {
  const { to, pubkey, enckey, amount } = parseArgs();

  const seedHex         = process.env.WALLET_SEED;
  const contractAddress = process.env.CONTRACT_ADDRESS;
  if (!seedHex)         { console.error('Missing WALLET_SEED in environment');         process.exit(1); }
  if (!contractAddress) { console.error('Missing CONTRACT_ADDRESS in environment');    process.exit(1); }

  // Resolve recipient → raw ZswapCoinPublicKey bytes + encryption public key
  let recipientBytes: Uint8Array;
  let recipientLabel: string;
  let resolvedEncKey: string | undefined = enckey;
  if (pubkey) {
    recipientBytes = Buffer.from(pubkey, 'hex');
    recipientLabel = pubkey;
  } else {
    try {
      const parsed = MidnightBech32m.parse(to!);
      const shAddr = parsed.decode(ShieldedAddress, 'preview');
      recipientBytes  = Buffer.from(shAddr.coinPublicKey.toHexString(), 'hex');
      resolvedEncKey  = shAddr.encryptionPublicKey.toHexString(); // always available from full shielded address
      recipientLabel  = to!;
    } catch (e) {
      console.error(`Invalid shielded address: ${to}`);
      process.exit(1);
    }
  }

  console.log(`\n${DIV}`);
  console.log(`  Minting ${amount.toLocaleString()} MNTT → ${recipientLabel!.slice(0, 40)}…`);
  console.log(`  Contract: ${contractAddress}`);
  console.log(DIV);

  const ctx = await spin('Building wallet', () => buildWallet(seedHex));

  console.log('  Syncing with network…');
  await Rx.firstValueFrom(
    ctx.wallet.state().pipe(
      Rx.throttleTime(2000),
      Rx.tap((s: any) => {
        const extract = (str: string, key: string) => { const m = str.match(new RegExp(`${key}:\\s*(\\d+)`)); return m ? m[1] : '?'; };
        const shStr   = String(s.shielded?.state?.state ?? '');
        const duStr   = String(s.dust?.state?.state ?? '');
        const shSlots = extract(shStr, 'first_free');
        const duSlots = extract(duStr, 'generating_tree_first_free');
        console.log(`  sync │ isSynced=${s.isSynced} | shield_slots=${shSlots} | dust_slots=${duSlots}`);
      }),
      Rx.filter((s: any) => s.isSynced),
    ),
  );
  process.stdout.write('\r  ✓ Synced                                              \n');

  const walletAndMidnightProvider = await spin('Configuring providers', () => makeProviders(ctx));
  const accountId        = walletAndMidnightProvider.getCoinPublicKey();
  const storagePassword  = `${Buffer.from(accountId, 'hex').toString('base64')}!`;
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

  const { load } = await loadCompiledContract();
  const compiledContract = load(ctx.mintAuthorityKey);

  const contract: any = await spin('Attaching to deployed contract', () =>
    (findDeployedContract as any)(providers, {
      compiledContract,
      contractAddress,
      privateStateId: PRIVATE_STATE_ID,
    }),
  );

  // Random 32-byte mint nonce — uniqueness is caller's responsibility
  const mintNonce = crypto.getRandomValues(new Uint8Array(32));

  // Build enc-key mapping if caller provided one (needed for wallets that don't use the
  // standard mn_shield-addr format, which normally encodes both coin+enc keys together)
  const coinPubKeyHex = Buffer.from(recipientBytes).toString('hex');
  const encKeyMapping = resolvedEncKey
    ? new Map([[coinPubKeyHex, resolvedEncKey]])
    : undefined;

  const txResult: any = await spin(`Minting ${amount.toLocaleString()} tokens (generating ZK proof…)`, () =>
    encKeyMapping
      ? (withContractScopedTransaction as any)(
          providers,
          async (txCtx: any) => { await contract.callTx.mintToUser(txCtx, amount, mintNonce, { bytes: recipientBytes }); },
          { additionalCoinEncPublicKeyMappings: encKeyMapping },
        )
      : contract.callTx.mintToUser(amount, mintNonce, { bytes: recipientBytes }),
  );

  const txHash = txResult?.public?.txHash ?? txResult?.txHash ?? txResult?.hash ?? JSON.stringify(Object.keys(txResult ?? {}));

  console.log(`\n${DIV}`);
  console.log('  ✓ Tokens minted successfully');
  console.log(`  Recipient : ${recipientLabel!}`);
  console.log(`  Amount    : ${amount.toLocaleString()} MNTT`);
  console.log(`  Tx hash   : ${txHash}`);
  console.log(DIV);

  await ctx.wallet.stop();
  process.exit(0);
};

main().catch((err) => {
  console.error('\n✗ Mint failed:', err);
  process.exit(1);
});
