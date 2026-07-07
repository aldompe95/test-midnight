import type * as __compactRuntime from '@midnight-ntwrk/compact-runtime';

export type Witnesses<PS> = {
  localSecretKey(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, Uint8Array];
}

export type ImpureCircuits<PS> = {
  initialize(context: __compactRuntime.CircuitContext<PS>,
             token_name_0: string,
             token_symbol_0: string,
             token_decimals_0: bigint,
             token_domain_sep_0: Uint8Array): __compactRuntime.CircuitResults<PS, []>;
  mintToSelf(context: __compactRuntime.CircuitContext<PS>,
             value_0: bigint,
             mint_nonce_0: Uint8Array): __compactRuntime.CircuitResults<PS, { nonce: Uint8Array,
                                                                              color: Uint8Array,
                                                                              value: bigint
                                                                            }>;
  mintToUser(context: __compactRuntime.CircuitContext<PS>,
             value_0: bigint,
             mint_nonce_0: Uint8Array,
             recipient_0: { bytes: Uint8Array }): __compactRuntime.CircuitResults<PS, { nonce: Uint8Array,
                                                                                        color: Uint8Array,
                                                                                        value: bigint
                                                                                      }>;
  mintAndSend(context: __compactRuntime.CircuitContext<PS>,
              mint_value_0: bigint,
              mint_nonce_0: Uint8Array,
              recipient_0: { bytes: Uint8Array },
              send_value_0: bigint): __compactRuntime.CircuitResults<PS, { change: { is_some: boolean,
                                                                                     value: { nonce: Uint8Array,
                                                                                              color: Uint8Array,
                                                                                              value: bigint
                                                                                            }
                                                                                   },
                                                                           sent: { nonce: Uint8Array,
                                                                                   color: Uint8Array,
                                                                                   value: bigint
                                                                                 }
                                                                         }>;
  transferAuthority(context: __compactRuntime.CircuitContext<PS>,
                    new_owner_0: Uint8Array,
                    new_nonce_0: Uint8Array): __compactRuntime.CircuitResults<PS, []>;
  pause(context: __compactRuntime.CircuitContext<PS>): __compactRuntime.CircuitResults<PS, []>;
  unpause(context: __compactRuntime.CircuitContext<PS>): __compactRuntime.CircuitResults<PS, []>;
}

export type ProvableCircuits<PS> = {
  initialize(context: __compactRuntime.CircuitContext<PS>,
             token_name_0: string,
             token_symbol_0: string,
             token_decimals_0: bigint,
             token_domain_sep_0: Uint8Array): __compactRuntime.CircuitResults<PS, []>;
  mintToSelf(context: __compactRuntime.CircuitContext<PS>,
             value_0: bigint,
             mint_nonce_0: Uint8Array): __compactRuntime.CircuitResults<PS, { nonce: Uint8Array,
                                                                              color: Uint8Array,
                                                                              value: bigint
                                                                            }>;
  mintToUser(context: __compactRuntime.CircuitContext<PS>,
             value_0: bigint,
             mint_nonce_0: Uint8Array,
             recipient_0: { bytes: Uint8Array }): __compactRuntime.CircuitResults<PS, { nonce: Uint8Array,
                                                                                        color: Uint8Array,
                                                                                        value: bigint
                                                                                      }>;
  mintAndSend(context: __compactRuntime.CircuitContext<PS>,
              mint_value_0: bigint,
              mint_nonce_0: Uint8Array,
              recipient_0: { bytes: Uint8Array },
              send_value_0: bigint): __compactRuntime.CircuitResults<PS, { change: { is_some: boolean,
                                                                                     value: { nonce: Uint8Array,
                                                                                              color: Uint8Array,
                                                                                              value: bigint
                                                                                            }
                                                                                   },
                                                                           sent: { nonce: Uint8Array,
                                                                                   color: Uint8Array,
                                                                                   value: bigint
                                                                                 }
                                                                         }>;
  transferAuthority(context: __compactRuntime.CircuitContext<PS>,
                    new_owner_0: Uint8Array,
                    new_nonce_0: Uint8Array): __compactRuntime.CircuitResults<PS, []>;
  pause(context: __compactRuntime.CircuitContext<PS>): __compactRuntime.CircuitResults<PS, []>;
  unpause(context: __compactRuntime.CircuitContext<PS>): __compactRuntime.CircuitResults<PS, []>;
}

export type PureCircuits = {
  ownerCommitment(sk_0: Uint8Array, n_0: Uint8Array): Uint8Array;
}

export type Circuits<PS> = {
  ownerCommitment(context: __compactRuntime.CircuitContext<PS>,
                  sk_0: Uint8Array,
                  n_0: Uint8Array): __compactRuntime.CircuitResults<PS, Uint8Array>;
  initialize(context: __compactRuntime.CircuitContext<PS>,
             token_name_0: string,
             token_symbol_0: string,
             token_decimals_0: bigint,
             token_domain_sep_0: Uint8Array): __compactRuntime.CircuitResults<PS, []>;
  mintToSelf(context: __compactRuntime.CircuitContext<PS>,
             value_0: bigint,
             mint_nonce_0: Uint8Array): __compactRuntime.CircuitResults<PS, { nonce: Uint8Array,
                                                                              color: Uint8Array,
                                                                              value: bigint
                                                                            }>;
  mintToUser(context: __compactRuntime.CircuitContext<PS>,
             value_0: bigint,
             mint_nonce_0: Uint8Array,
             recipient_0: { bytes: Uint8Array }): __compactRuntime.CircuitResults<PS, { nonce: Uint8Array,
                                                                                        color: Uint8Array,
                                                                                        value: bigint
                                                                                      }>;
  mintAndSend(context: __compactRuntime.CircuitContext<PS>,
              mint_value_0: bigint,
              mint_nonce_0: Uint8Array,
              recipient_0: { bytes: Uint8Array },
              send_value_0: bigint): __compactRuntime.CircuitResults<PS, { change: { is_some: boolean,
                                                                                     value: { nonce: Uint8Array,
                                                                                              color: Uint8Array,
                                                                                              value: bigint
                                                                                            }
                                                                                   },
                                                                           sent: { nonce: Uint8Array,
                                                                                   color: Uint8Array,
                                                                                   value: bigint
                                                                                 }
                                                                         }>;
  transferAuthority(context: __compactRuntime.CircuitContext<PS>,
                    new_owner_0: Uint8Array,
                    new_nonce_0: Uint8Array): __compactRuntime.CircuitResults<PS, []>;
  pause(context: __compactRuntime.CircuitContext<PS>): __compactRuntime.CircuitResults<PS, []>;
  unpause(context: __compactRuntime.CircuitContext<PS>): __compactRuntime.CircuitResults<PS, []>;
}

export type Ledger = {
  readonly state: number;
  readonly name: string;
  readonly symbol: string;
  readonly decimals: bigint;
  readonly domain_sep: Uint8Array;
  readonly owner: Uint8Array;
  readonly nonce: Uint8Array;
}

export type ContractReferenceLocations = any;

export declare const contractReferenceLocations : ContractReferenceLocations;

export declare class Contract<PS = any, W extends Witnesses<PS> = Witnesses<PS>> {
  witnesses: W;
  circuits: Circuits<PS>;
  impureCircuits: ImpureCircuits<PS>;
  provableCircuits: ProvableCircuits<PS>;
  constructor(witnesses: W);
  initialState(context: __compactRuntime.ConstructorContext<PS>): __compactRuntime.ConstructorResult<PS>;
}

export declare function ledger(state: __compactRuntime.StateValue | __compactRuntime.ChargedState): Ledger;
export declare const pureCircuits: PureCircuits;
