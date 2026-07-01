import { describe, it, expect } from "vitest";
import {
  readUint32LE,
  writeUint32LE,
  convertSizeCode,
  chooseSizeCode,
  readCString,
  writeCString,
  detectPackgetStatus,
} from "../src/psb/binary.js";
import { PackgetStatus } from "../src/psb/types.js";

describe("binary", () => {
  describe("uint32 LE read/write", () => {
    it("round-trips value 300", () => {
      const buf = new Uint8Array(4);
      writeUint32LE(buf, 300, 0);
      expect(readUint32LE(buf, 0)).toBe(300);
    });

    it("round-trips max uint32", () => {
      const buf = new Uint8Array(4);
      writeUint32LE(buf, 0xffffffff, 0);
      expect(readUint32LE(buf, 0)).toBe(0xffffffff);
    });

    it("writes at correct offset", () => {
      const buf = new Uint8Array(12);
      writeUint32LE(buf, 0xdeadbeef, 4);
      writeUint32LE(buf, 0xcafebabe, 8);
      expect(readUint32LE(buf, 0)).toBe(0);
      expect(readUint32LE(buf, 4)).toBe(0xdeadbeef);
      expect(readUint32LE(buf, 8)).toBe(0xcafebabe);
    });
  });

  describe("convertSizeCode", () => {
    it("maps 0x0D → 1", () => {
      expect(convertSizeCode(0x0d)).toBe(1);
    });

    it("maps 0x0E → 2", () => {
      expect(convertSizeCode(0x0e)).toBe(2);
    });

    it("maps 0x0F → 3", () => {
      expect(convertSizeCode(0x0f)).toBe(3);
    });

    it("maps 0x10 → 4", () => {
      expect(convertSizeCode(0x10)).toBe(4);
    });

    it("throws on unknown code", () => {
      expect(() => convertSizeCode(0xab)).toThrow("Unknown offset size code");
    });
  });

  describe("chooseSizeCode", () => {
    it("returns 0x0D for values < 256", () => {
      expect(chooseSizeCode(0)).toBe(0x0d);
      expect(chooseSizeCode(255)).toBe(0x0d);
    });

    it("returns 0x0E for values 256–65535", () => {
      expect(chooseSizeCode(256)).toBe(0x0e);
      expect(chooseSizeCode(300)).toBe(0x0e);
      expect(chooseSizeCode(65535)).toBe(0x0e);
    });

    it("returns 0x0F for values 65536–16777215", () => {
      expect(chooseSizeCode(65536)).toBe(0x0f);
      expect(chooseSizeCode(70000)).toBe(0x0f);
      expect(chooseSizeCode(16777215)).toBe(0x0f);
    });

    it("returns 0x10 for values >= 16777216", () => {
      expect(chooseSizeCode(16777216)).toBe(0x10);
      expect(chooseSizeCode(0xffffffff)).toBe(0x10);
    });
  });

  describe("C-string read/write", () => {
    it("round-trips English text", () => {
      const buf = new Uint8Array(256);
      const offset = writeCString(buf, 0, "Hello, world!");
      const result = readCString(buf, 0);
      expect(result).toBe("Hello, world!");
      expect(offset).toBe(14); // 13 chars + null
    });

    it("round-trips Japanese text", () => {
      const buf = new Uint8Array(256);
      const str = "こんにちは";
      const offset = writeCString(buf, 0, str);
      const result = readCString(buf, 0);
      expect(result).toBe(str);
      // "こんにちは" is 5 chars, each 3 bytes in UTF-8 = 15 + 1 null = 16
      expect(offset).toBe(16);
    });

    it("reads C-string at non-zero offset", () => {
      const buf = new Uint8Array(256);
      const end = writeCString(buf, 10, "test");
      const result = readCString(buf, 10);
      expect(result).toBe("test");
      expect(end).toBe(15); // 10 + 4 + 1 null
    });

    it("throws when no null byte found", () => {
      const buf = new Uint8Array(10);
      buf.fill(0x41); // all 'A'
      expect(() => readCString(buf, 0)).toThrow();
    });

    it("empty string writes only null byte", () => {
      const buf = new Uint8Array(16);
      const offset = writeCString(buf, 0, "");
      expect(offset).toBe(1);
      const result = readCString(buf, 0);
      expect(result).toBe("");
    });
  });

  describe("detectPackgetStatus", () => {
    it("detects MDF signature (m,d,f)", () => {
      const buf = new Uint8Array([0x6d, 0x64, 0x66, 0x00, 0x00]);
      expect(detectPackgetStatus(buf)).toBe(PackgetStatus.MDF);
    });

    it("detects PSB signature (P,S,B)", () => {
      const buf = new Uint8Array([0x50, 0x53, 0x42, 0x00, 0x00]);
      expect(detectPackgetStatus(buf)).toBe(PackgetStatus.PSB);
    });

    it("detects MDF when 4th byte varies", () => {
      const buf = new Uint8Array([0x6d, 0x64, 0x66, 0xff]);
      expect(detectPackgetStatus(buf)).toBe(PackgetStatus.MDF);
    });

    it("detects PSB when 4th byte varies", () => {
      const buf = new Uint8Array([0x50, 0x53, 0x42, 0xab]);
      expect(detectPackgetStatus(buf)).toBe(PackgetStatus.PSB);
    });

    it("returns Invalid for unknown signature", () => {
      const buf = new Uint8Array([0xff, 0xff, 0xff, 0x00]);
      expect(detectPackgetStatus(buf)).toBe(PackgetStatus.Invalid);
    });
  });
});
