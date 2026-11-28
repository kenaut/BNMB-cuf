#!/usr/bin/env node
/**
 * 密码哈希单元测试（Node 原生运行，直接导入 Worker 的 TS 源码）。
 * 覆盖：旧参数哈希校验、当前参数哈希校验、错误密码、非法格式、登录时升级旧哈希、耗时参考。
 *
 * 运行：npm run test:crypto（Node >= 22.6 通过内置类型剥离加载 .ts）
 * 不访问网络与线上资源。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PBKDF2_ITERATIONS,
  PBKDF2_MIN_ITERATIONS,
  hashPassword,
  verifyPassword,
} from "../src/lib/crypto.ts";

const PASSWORD = "CorrectHorseBattery1!";

test("当前默认迭代次数为 OWASP 建议值（>=600000）", () => {
  assert.ok(PBKDF2_ITERATIONS >= 600_000, `当前 ${PBKDF2_ITERATIONS}`);
  assert.ok(PBKDF2_MIN_ITERATIONS >= 100_000);
});

test("旧参数（100000 次）哈希仍可登录，并返回其迭代次数", async () => {
  const stored = await hashPassword(PASSWORD, PBKDF2_MIN_ITERATIONS);
  const result = await verifyPassword(PASSWORD, stored);
  assert.equal(result.ok, true);
  assert.equal(result.iterations, PBKDF2_MIN_ITERATIONS);
});

test("当前参数哈希校验通过且迭代次数正确", async () => {
  const stored = await hashPassword(PASSWORD);
  assert.match(stored, new RegExp(`^pbkdf2\\$${PBKDF2_ITERATIONS}\\$`));
  const result = await verifyPassword(PASSWORD, stored);
  assert.equal(result.ok, true);
  assert.equal(result.iterations, PBKDF2_ITERATIONS);
});

test("错误密码校验失败", async () => {
  const stored = await hashPassword(PASSWORD, PBKDF2_MIN_ITERATIONS);
  const result = await verifyPassword(`${PASSWORD}x`, stored);
  assert.equal(result.ok, false);
  assert.equal(result.iterations, PBKDF2_MIN_ITERATIONS);
});

test("非法哈希格式返回 ok=false，不抛异常", async () => {
  for (const bad of ["", "plain", "md5$1$aa$bb", "pbkdf2$abc$aa$bb", "pbkdf2$0$aa$bb"]) {
    const result = await verifyPassword(PASSWORD, bad);
    assert.equal(result.ok, false, bad);
    assert.equal(result.iterations, 0, bad);
  }
});

test("登录时升级旧哈希：旧哈希校验后可用当前参数重哈希并继续通过", async () => {
  const oldStored = await hashPassword(PASSWORD, PBKDF2_MIN_ITERATIONS);
  const before = await verifyPassword(PASSWORD, oldStored);
  assert.equal(before.ok, true);
  assert.ok(before.iterations < PBKDF2_ITERATIONS);

  const upgraded = await hashPassword(PASSWORD);
  const after = await verifyPassword(PASSWORD, upgraded);
  assert.equal(after.ok, true);
  assert.equal(after.iterations, PBKDF2_ITERATIONS);
});

test("耗时参考：600000 次 PBKDF2-SHA256 单次校验应在可接受范围", async () => {
  const stored = await hashPassword(PASSWORD);
  const started = Date.now();
  await verifyPassword(PASSWORD, stored);
  const elapsed = Date.now() - started;
  console.log(`  600000 次 PBKDF2-SHA256 校验耗时：${elapsed}ms`);
  assert.ok(elapsed < 10_000, `${elapsed}ms`);
});
