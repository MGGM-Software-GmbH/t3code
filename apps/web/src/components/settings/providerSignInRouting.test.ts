import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  RelayConnectionTarget,
  SshConnectionTarget,
  type ConnectionTarget,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";

import { describe, expect, it } from "vite-plus/test";

import { desktopLocalConnectionId } from "../../connection/desktopLocal";
import { isLocalConnection } from "./providerSignInRouting";

const environmentId = EnvironmentId.make("environment-1");

function preparedConnection(target: ConnectionTarget, httpBaseUrl: string): PreparedConnection {
  return {
    environmentId,
    label: "Test environment",
    httpBaseUrl,
    socketUrl: httpBaseUrl.replace(/^http/u, "ws"),
    httpAuthorization: null,
    target,
  };
}

describe("isLocalConnection", () => {
  it("treats loopback primary and desktop local backends as same-machine connections", () => {
    expect(
      isLocalConnection(
        preparedConnection(
          new PrimaryConnectionTarget({
            environmentId,
            label: "Local WSL",
            httpBaseUrl: "http://127.0.0.1:3773",
            wsBaseUrl: "ws://127.0.0.1:3773",
          }),
          "http://127.0.0.1:3773",
        ),
      ),
    ).toBe(true);
    expect(
      isLocalConnection(
        preparedConnection(
          new PrimaryConnectionTarget({
            environmentId,
            label: "Local WSL",
            httpBaseUrl: "http://localhost:3773",
            wsBaseUrl: "ws://localhost:3773",
          }),
          "http://localhost:3773",
        ),
      ),
    ).toBe(true);
    expect(
      isLocalConnection(
        preparedConnection(
          new BearerConnectionTarget({
            environmentId,
            label: "Desktop WSL",
            connectionId: desktopLocalConnectionId("wsl:Ubuntu"),
          }),
          "http://127.0.0.1:3773",
        ),
      ),
    ).toBe(true);
  });

  it("treats external SSH-tunnelled loopback bearer connections as remote", () => {
    expect(
      isLocalConnection(
        preparedConnection(
          new BearerConnectionTarget({
            environmentId,
            label: "kiworker01",
            connectionId: "conn-kiworker01",
          }),
          "http://127.0.0.1:13776",
        ),
      ),
    ).toBe(false);
    expect(
      isLocalConnection(
        preparedConnection(
          new BearerConnectionTarget({
            environmentId,
            label: "kiworker01",
            connectionId: "conn-kiworker01",
          }),
          "http://localhost:13776",
        ),
      ),
    ).toBe(false);
  });

  it("treats non-loopback, SSH, relay, and missing connections as remote", () => {
    expect(isLocalConnection(null)).toBe(false);
    expect(
      isLocalConnection(
        preparedConnection(
          new PrimaryConnectionTarget({
            environmentId,
            label: "LAN host",
            httpBaseUrl: "http://192.168.2.159:3773",
            wsBaseUrl: "ws://192.168.2.159:3773",
          }),
          "http://192.168.2.159:3773",
        ),
      ),
    ).toBe(false);
    expect(
      isLocalConnection(
        preparedConnection(
          new BearerConnectionTarget({
            environmentId,
            label: "Desktop WSL NAT",
            connectionId: desktopLocalConnectionId("wsl:Ubuntu"),
          }),
          "http://172.24.66.27:3773",
        ),
      ),
    ).toBe(false);
    expect(
      isLocalConnection(
        preparedConnection(
          new SshConnectionTarget({
            environmentId,
            label: "Built-in SSH",
            connectionId: "ssh-1",
          }),
          "http://127.0.0.1:54321",
        ),
      ),
    ).toBe(false);
    expect(
      isLocalConnection(
        preparedConnection(
          new RelayConnectionTarget({
            environmentId,
            label: "Relay host",
          }),
          "https://relay.example.com",
        ),
      ),
    ).toBe(false);
  });
});
