export enum PackgetStatus {
  MDF = "MDF",
  PSB = "PSB",
  Invalid = "Invalid",
}

export interface PSBHeader {
  signature: number;
  version: number;
  unk1: number;
  unk2: number;
  strOffPos: number;
  strDataPos: number;
  resOffPos: number;
  resLenPos: number;
  resDataPos: number;
  resIndexTree: number;
}

export type OffsetSizeCode = 0x0d | 0x0e | 0x0f | 0x10;
