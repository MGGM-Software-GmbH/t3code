import { describe, expect, it, vi } from "vite-plus/test";
import { FogBugzApi, normalizeFogBugzUrl } from "./FogBugzApi.ts";

describe("FogBugz API", () => {
  it("reports invalid search syntax separately from other rejected commands", async () => {
    const api = new FogBugzApi(
      "https://fogbugz.example/",
      async () => new Response('<response><error code="10">Invalid input</error></response>'),
    );
    await expect(api.caseDetails("test-token", 42)).rejects.toMatchObject({
      code: "invalid_query",
    });
    await expect(api.areas("test-token", 12)).rejects.toMatchObject({ code: "access" });
  });

  it("loads areas for one project and rejects invalid or foreign areas", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, request) => {
      const parameters = new URLSearchParams(String(request?.body));
      expect(parameters.get("cmd")).toBe("listAreas");
      expect(parameters.get("ixProject")).toBe("12");
      return new Response(
        "<response><areas><area><ixArea>5</ixArea><sArea>Support &amp; Maintenance</sArea><ixProject>12</ixProject></area></areas></response>",
      );
    });
    const api = new FogBugzApi("https://fogbugz.example/", fetch);
    expect(await api.areas("private-token", 12)).toEqual([
      { id: 5, name: "Support & Maintenance" },
    ]);
    for (const area of [
      "<area><ixArea>5</ixArea><sArea>Foreign</sArea><ixProject>99</ixProject></area>",
      "<area><ixArea>0</ixArea><sArea>Invalid</sArea><ixProject>12</ixProject></area>",
      "<area><ixArea>5</ixArea><sArea>Missing project</sArea></area>",
    ]) {
      fetch.mockImplementation(
        async () => new Response(`<response><areas>${area}</areas></response>`),
      );
      await expect(api.areas("private-token", 12)).rejects.toThrow();
    }
    fetch.mockImplementation(async () => new Response("<response><areas/></response>"));
    expect(await api.areas("private-token", 12)).toEqual([]);
  });
  it("detects optional extensions without creating a browser session or case repository", async () => {
    let modern = false;
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, request) => {
      const parameters = new URLSearchParams(String(request?.body));
      switch (parameters.get("cmd")) {
        case "listProjects":
          return new Response(
            `<response><projects><project><ixProject>12</ixProject><sProject>OPS</sProject></project></projects>${modern ? "<projectGroups/>" : ""}</response>`,
          );
        case "browserSession":
          expect(parameters.has("token")).toBe(false);
          return new Response(
            `<response><error code="${modern ? 10 : 3}">Private message</error></response>`,
          );
        case "caseGitRepository":
          expect(parameters.get("ixBug")).toBe("0");
          return new Response(
            `<response><error code="${modern ? 13 : 27}">Private message</error></response>`,
          );
        default:
          throw new Error("Unexpected API command");
      }
    });
    const api = new FogBugzApi("https://fogbugz.example/", fetch);
    expect(await api.capabilities("private-token")).toEqual({
      projectGroups: false,
      browserSession: false,
      caseGit: false,
    });
    expect(await api.projects("private-token")).toEqual([{ id: 12, name: "OPS", groups: [] }]);
    await expect(api.projects("private-token", true)).rejects.toMatchObject({
      code: "project_groups_unsupported",
    });
    modern = true;
    expect(await api.capabilities("private-token")).toEqual({
      projectGroups: true,
      browserSession: true,
      caseGit: true,
    });
    fetch.mockResolvedValue(
      new Response('<response><error code="3">Expired secret</error></response>'),
    );
    await expect(api.capabilities("private-token")).rejects.toMatchObject({
      code: "authentication",
    });
    fetch.mockResolvedValue(new Response("Unavailable", { status: 503 }));
    await expect(api.capabilities("private-token")).rejects.toMatchObject({ code: "network" });
  });

  it("distinguishes resolved and closed cases using the status catalog and preserves assignment events", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, request) => {
      const parameters = new URLSearchParams(String(request?.body));
      if (parameters.get("cmd") === "listStatuses")
        return new Response(
          "<response><statuses><status><ixStatus>9</ixStatus></status></statuses></response>",
        );
      if (parameters.get("cols") === "ixBug,events")
        return new Response(
          "<response><cases><case><ixBug>42</ixBug><events><event><ixBugEvent>1</ixBugEvent><sVerb>Opened</sVerb><ixPersonAssignedTo>0</ixPersonAssignedTo><dt>2026-10-30T12:00:00Z</dt></event><event><ixBugEvent>2</ixBugEvent><sVerb>Assigned</sVerb><ixPersonAssignedTo>7</ixPersonAssignedTo><dt>2026-10-30T12:01:00Z</dt></event></events></case></cases></response>",
        );
      return new Response(
        "<response><cases><case><ixBug>42</ixBug><ixProject>12</ixProject><ixArea>1</ixArea><ixStatus>9</ixStatus><fOpen>true</fOpen><ixPersonAssignedTo>7</ixPersonAssignedTo><ixBugEventLatest>2</ixBugEventLatest><dtOpened>2026-10-30T12:00:00Z</dtOpened></case><case><ixBug>43</ixBug><ixProject>12</ixProject><ixArea>1</ixArea><ixStatus>9</ixStatus><fOpen>false</fOpen><ixPersonAssignedTo>7</ixPersonAssignedTo><ixBugEventLatest>3</ixBugEventLatest><dtOpened>2026-10-30T12:00:00Z</dtOpened></case></cases></response>",
      );
    });
    const api = new FogBugzApi("https://fogbugz.example/", fetch);
    const states = await api.caseStates("private-token", "project:=12 assignedto:me");
    expect(states).toMatchObject([
      { id: 42, resolved: true, open: true },
      { id: 43, resolved: true, open: false },
    ]);
    expect(await api.assignmentEvents("private-token", 42)).toEqual([
      { id: 1, verb: "Opened", assignedTo: 0, createdAt: "2026-10-30T12:00:00.000Z" },
      { id: 2, verb: "Assigned", assignedTo: 7, createdAt: "2026-10-30T12:01:00.000Z" },
    ]);
    fetch.mockImplementation(async () => new Response("<response><statuses/></response>"));
    await expect(api.caseStates("private-token", "project:=12")).rejects.toMatchObject({
      code: "response",
    });
    fetch.mockImplementation(
      async (_url, request) =>
        new Response(
          new URLSearchParams(String(request?.body)).get("cmd") === "listStatuses"
            ? "<response><statuses/></response>"
            : "<response><cases><case><ixBug>42</ixBug><ixProject>12</ixProject><ixArea>1</ixArea><ixStatus>1</ixStatus><fOpen>unknown</fOpen></case></cases></response>",
        ),
    );
    await expect(api.caseStates("private-token", "project:=12")).rejects.toMatchObject({
      code: "response",
    });
  });
  it("loads visible case history as text with a POST and rejects a different case", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        new Response(
          "<response><cases><case><ixBug>42</ixBug><events><event><ixBugEvent>501</ixBugEvent><sPerson>Test &amp; User</sPerson><evtDescription><![CDATA[Assigned to Support by Test &amp; User]]></evtDescription><dt>2026-10-29T08:00:00Z</dt><s><![CDATA[Requirements <with markup>\nSecond line]]></s></event></events></case></cases></response>",
        ),
      );
    const api = new FogBugzApi("https://fogbugz.example/", fetch);
    expect((await api.caseDetails("private-token", 42)).events).toEqual([
      {
        id: 501,
        author: "Test & User",
        evtDescription: "Assigned to Support by Test &amp; User",
        createdAt: "2026-10-29T08:00:00.000Z",
        text: "Requirements <with markup>\nSecond line",
      },
    ]);
    expect(fetch.mock.calls[0]?.[1]?.method).toBe("POST");
    const body = new URLSearchParams(String(fetch.mock.calls[0]?.[1]?.body));
    expect(Object.fromEntries(body)).toMatchObject({
      q: "42",
      cols: expect.stringContaining("fallaufwand"),
      eventsOrder: "asc",
      eventsLimit: "0",
    });
    expect(String(fetch.mock.calls[0]?.[0])).not.toContain("private-token");
    fetch.mockResolvedValue(
      new Response("<response><cases><case><ixBug>43</ixBug><events/></case></cases></response>"),
    );
    await expect(api.caseDetails("private-token", 42)).rejects.toMatchObject({ code: "access" });
    fetch.mockResolvedValue(
      new Response("<response><cases><case><ixBug>42</ixBug><events/></case></cases></response>"),
    );
    expect(await api.caseDetails("private-token", 42)).toEqual({ events: [] });
  });
  it("keeps zero, fractional and over-budget hours distinct from an absent or incomplete billing block", async () => {
    const daten =
      "<hrsBillableEst>4.5</hrsBillableEst><hrsCurrEst>8</hrsCurrEst><hrsXtTotal>9</hrsXtTotal><hrsXtBillable>5</hrsXtBillable><hrsXtCurrentMonthTotal>1</hrsXtCurrentMonthTotal><hrsXtCurrentMonthBillable>0</hrsXtCurrentMonthBillable>";
    let xml = daten;
    const api = new FogBugzApi(
      "https://fogbugz.example/",
      async () =>
        new Response(
          "<response><cases><case><ixBug>12</ixBug><events/><ixFixFor>1</ixFixFor><sFixFor>Undecided</sFixFor><sArea>Backend</sArea><labels><label name='OPS' color='009900'/></labels><fInternal>true</fInternal><fallaufwand>" +
            xml +
            "</fallaufwand></case></cases></response>",
        ),
    );
    expect(await api.caseDetails("test", 12)).toEqual({
      events: [],
      bereich: "Backend",
      intern: true,
      labels: [{ name: "OPS", color: "009900" }],
      aufwand: {
        hrsBillableEst: 4.5,
        hrsCurrEst: 8,
        hrsXtTotal: 9,
        hrsXtBillable: 5,
        hrsXtCurrentMonthTotal: 1,
        hrsXtCurrentMonthBillable: 0,
      },
    });
    xml = daten.replace(">0<", "><");
    await expect(api.caseDetails("test", 12)).rejects.toMatchObject({ code: "response" });
  });
  it("keeps release facts within the scope of the FogBugz response", async () => {
    let xml =
      "<releaseResult><internal>false</internal><releases><sName>R1</sName><dtTestReleasePlannedLabel>07.12.</dtTestReleasePlannedLabel><sCustomerLiveWeek>2026-W51</sCustomerLiveWeek><sTestOwner>Private</sTestOwner></releases></releaseResult>";
    const api = new FogBugzApi(
      "https://fogbugz.example/",
      async () => new Response("<response>" + xml + "</response>"),
    );
    expect(await api.fallReleases("test", 12)).toEqual([
      { name: "R1", testDatum: "07.12.", live: "2026-W51" },
    ]);
    xml = '<error code="13" type="RELEASE_DISABLED"/>';
    expect(await api.fallReleases("test", 12)).toEqual([]);
    xml = '<error code="0" type="RELEASE_UNAVAILABLE"/>';
    await expect(api.fallReleases("test", 12)).rejects.toMatchObject({ _tag: "FogBugzError" });
  });
  it("sends credentials and tokens only in POST bodies and refuses redirects", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        new Response("<response><token><![CDATA[private-token]]></token></response>"),
      );
    const api = new FogBugzApi("https://fogbugz.example/instance/", fetch);
    expect(await api.login("someone@example.test", "private-password")).toBe("private-token");
    const [url, request] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("https://fogbugz.example/instance/api.asp");
    expect(request?.method).toBe("POST");
    expect(request?.redirect).toBe("error");
    expect(String(request?.body)).toContain("password=private-password");
    expect(String(url)).not.toContain("private");
  });

  it("decodes the XML fields, entities and CDATA emitted by our FogBugz", async () => {
    const caseResponse =
      '<response><cases count="1"><case ixBug="42"><ixBug>42</ixBug><sTitle><![CDATA[Fix <title>]]></sTitle><ixProject>12</ixProject><ixArea>1</ixArea><sProject>OPS</sProject><sStatus>Active</sStatus><fOpen>true</fOpen><ixPersonAssignedTo>7</ixPersonAssignedTo><sPersonAssignedTo>Test Person</sPersonAssignedTo><ixPriority>2</ixPriority><sPriority>Normal</sPriority><ixCategory>1</ixCategory><sCategory>Bug</sCategory><dtCaseNotified>2026-10-29T08:00:00Z</dtCaseNotified><dtLastUpdated></dtLastUpdated></case></cases></response>';
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        new Response(
          "<response><person><ixPerson>7</ixPerson><sFullName>Müller &amp; Sohn</sFullName></person></response>",
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          "<response><projects><project><ixProject>12</ixProject><sProject>OPS</sProject></project></projects><projectGroups><membership><ixProject>12</ixProject><ixProjectGroup>3</ixProjectGroup><sProjectGroup>MGGM</sProjectGroup></membership></projectGroups></response>",
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          "<response><categories><category><ixCategory>1</ixCategory><nIconType>1</nIconType></category></categories></response>",
        ),
      )
      .mockResolvedValueOnce(new Response(caseResponse));
    const api = new FogBugzApi("https://fogbugz.example/", fetch);
    expect(await api.person("secret")).toEqual({ id: 7, name: "Müller & Sohn" });
    expect(await api.projects("secret")).toEqual([
      { id: 12, name: "OPS", groups: [{ id: 3, name: "MGGM" }] },
    ]);
    expect(await api.cases("secret", "assignedto:me")).toEqual([
      {
        id: 42,
        title: "Fix <title>",
        projectId: 12,
        areaId: 1,
        projectName: "OPS",
        status: "Active",
        open: true,
        assignedTo: 7,
        assignedToName: "Test Person",
        priority: "Normal",
        priorityId: 2,
        categoryId: 1,
        categoryName: "Bug",
        categoryIconType: 1,
        openedAt: null,
        notifiedAt: "2026-10-29T08:00:00.000Z",
        updatedAt: null,
      },
    ]);
    fetch
      .mockResolvedValueOnce(
        new Response(
          "<response><categories><category><ixCategory>1</ixCategory><nIconType>1</nIconType></category></categories></response>",
        ),
      )
      .mockResolvedValueOnce(
        new Response(caseResponse.replace(/<dtCaseNotified>.*?<\/dtCaseNotified>/, "")),
      );
    expect((await api.cases("secret", "assignedto:me"))[0]?.notifiedAt).toBeNull();
  });

  it("requests a case repository by POST and rejects malformed repository identities", async () => {
    const repositoryId = "3c6f10e1-bc67-4f16-9145-4419476f6fd1";
    const limits = {
      fileBytes: 26214400,
      groupBytes: 104857600,
      groupFiles: 100,
      repositoryBytes: 524288000,
    };
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        new Response(
          `<response><caseGit><![CDATA[${JSON.stringify({ repositoryId, canWrite: true, limits })}]]></caseGit></response>`,
        ),
      );
    const api = new FogBugzApi("https://fogbugz.example/subpath/", fetch);
    expect(await api.caseGitRepository("private-token", 42)).toEqual({
      repositoryId,
      canWrite: true,
      limits,
    });
    expect(String(fetch.mock.calls[0]?.[0])).toBe("https://fogbugz.example/subpath/api.asp");
    expect(fetch.mock.calls[0]?.[1]?.method).toBe("POST");
    expect(new URLSearchParams(String(fetch.mock.calls[0]?.[1]?.body)).get("ixBug")).toBe("42");
    for (const [code, expected] of [
      ["13", "case_git_unavailable"],
      ["3", "authentication"],
      ["27", "unsupported"],
      ["90", "access"],
    ]) {
      fetch.mockImplementation(
        async () =>
          new Response(`<response><error code="${code}">Private message</error></response>`),
      );
      await expect(api.caseGitRepository("private-token", 42)).rejects.toMatchObject({
        code: expected,
      });
      if (code === "13")
        await expect(api.projects("private-token")).rejects.toMatchObject({ code: "access" });
    }
    for (const body of [
      "{}",
      "not-json",
      '{"repositoryId":"../outside","canWrite":true}',
      JSON.stringify({ repositoryId, canWrite: true }),
      JSON.stringify({ repositoryId, canWrite: true, limits: { ...limits, fileBytes: 0 } }),
      JSON.stringify({ repositoryId, canWrite: true, limits: { ...limits, groupFiles: -1 } }),
    ]) {
      fetch.mockResolvedValue(
        new Response(`<response><caseGit><![CDATA[${body}]]></caseGit></response>`),
      );
      await expect(api.caseGitRepository("private-token", 42)).rejects.toMatchObject({
        code: "response",
      });
    }
  });

  it("exchanges a token by POST for a separate browser cookie bound to the configured person", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(
      async () =>
        new Response("<response><session><ixPerson>7</ixPerson></session></response>", {
          headers: { "Set-Cookie": "fbToken=browser-session; Path=/; HttpOnly" },
        }),
    );
    const api = new FogBugzApi("https://fogbugz.example/", fetch);
    expect(await api.browserSession("private-api-token", 7)).toBe("browser-session");
    expect(String(fetch.mock.calls[0]?.[0])).toBe("https://fogbugz.example/api.asp");
    expect(fetch.mock.calls[0]?.[1]?.method).toBe("POST");
    expect(String(fetch.mock.calls[0]?.[1]?.body)).toContain("token=private-api-token");
    await expect(api.browserSession("private-api-token", 8)).rejects.toMatchObject({
      code: "authentication",
    });
    fetch.mockResolvedValue(
      new Response("<response><session><ixPerson>7</ixPerson></session></response>"),
    );
    await expect(api.browserSession("private-api-token", 7)).rejects.toMatchObject({
      code: "authentication",
    });
  });

  it.each([
    ['<response><error code="3">secret remote error</error></response>', "authentication"],
    ['<response><error code="13">secret remote error</error></response>', "access"],
    ["<html>login</html>", "response"],
    ['<!DOCTYPE response [<!ENTITY test SYSTEM "file:///etc/passwd">]><response/>', "response"],
    ["<response><cases>", "response"],
  ])("rejects API and malformed responses without exposing their contents", async (xml, code) => {
    const api = new FogBugzApi(
      "https://fogbugz.example/",
      vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(xml)),
    );
    await expect(api.cases("secret", "42")).rejects.toMatchObject({ code });
  });

  it.each([
    "http://example.test/",
    "http://8.8.8.8/",
    "http://172.32.0.1/",
    "http://192.169.2.159/",
    "http://192.168.2.159.example.test/",
    "http://[2606:4700:4700::1111]/",
    "https://name:password@example.test/",
    "https://example.test/?token=secret",
    "file:///tmp/test",
    "https://example.test/#secret",
  ])("rejects unsafe connection URL %s", (url) => {
    expect(() => normalizeFogBugzUrl(url)).toThrow();
  });

  it("accepts HTTPS subpaths and HTTP on localhost or private IP addresses", () => {
    expect(normalizeFogBugzUrl("https://example.test/fogbugz")).toBe(
      "https://example.test/fogbugz/",
    );
    expect(normalizeFogBugzUrl("http://127.0.0.1:18080")).toBe("http://127.0.0.1:18080/");
    for (const host of ["192.168.2.159", "10.0.0.1", "172.16.0.1", "172.31.255.254", "[fd00::1]"]) {
      expect(normalizeFogBugzUrl(`http://${host}:18080/fogbugz`)).toBe(
        `http://${host}:18080/fogbugz/`,
      );
    }
  });

  it("parses styled labels on case lists and extended falldetail metadata, attachments, and mutations", async () => {
    const calls: Array<{ cmd: string | null; params: Record<string, string> }> = [];
    const fallDetailJson = JSON.stringify({
      fMostRecentEventFirst: true,
      fMggmView: true,
      fCanChangeLabels: true,
      fAllowEventReactions: true,
      fCaseNotificationsEnabled: true,
      dtDue: "2026-12-20T12:00:00Z",
      sCustomerEmail: "customer@example.test",
      tags: ["urgent", "billing"],
      uuidXtProject: "{AAAA-1111}",
      sXtProject: "Client -> Main",
      parent: {
        ixBug: 10,
        fReadable: true,
        fOpen: true,
        sTitle: "Parent case",
        sStatus: "Active",
        ixCategory: 2,
        sCategory: "Feature",
        nIconType: 2,
        ixProject: 12,
        sProject: "OPS",
      },
      subcases: [{ ixBug: 55, fReadable: false, fOpen: false }],
      notifications: {
        serverNow: "2026-12-05T18:00:00Z",
        caseSnapshot: "snap-case",
        events: [
          {
            event: 501,
            bug: 42,
            notified: "2026-12-05T17:00:00",
            oldest: "2026-12-05T17:00:00",
            read: null,
            actor: "Jane Doe",
            original: null,
            reason: 2,
            reasonLabel: "Zugewiesen",
            snapshot: "snap-ev-501",
            undoUntil: "2026-12-05T18:55:00",
          },
        ],
      },
      hinweise: {
        zielfehler: "",
        zuordnungFehlt: false,
        zuordnungText: "",
        freigabeFehlt: true,
        freigabeText: "Approval missing",
        bugAbrechenbar: false,
        bugText: "",
        mehrGesamt: "",
        mehrFreigabe: "",
        erstpruefung: true,
        metadatenZustand: "vorhanden",
        metadatenVorschlag: {
          vorschlagId: 99,
          werte: {
            falltitel: "Improved title",
            kategorie: 2,
            labels: [7],
          },
          katalog: {
            kategorien: { "2": "Feature" },
            labels: {
              "7": {
                id: 7,
                name: "Prio 0",
                color: "cc0000",
                description: "Critical",
                mggmOnly: true,
              },
            },
          },
        },
      },
      eventsMeta: {
        "501": {
          fPinned: true,
          nPinOrder: 1,
          dtPinned: "2026-12-05T17:30:00Z",
          fCanTogglePin: true,
          fCanToggleInternal: true,
          fEditable: true,
          fEmail: true,
          sFormat: "",
          ixEdit: 4,
          dtRevised: "2026-12-05T17:45:00Z",
          sRevisedBy: "Editor",
          sEmailOverride: "Revised plaintext email body",
          fCanAddReaction: true,
          reactions: [
            {
              key: "+1",
              count: 1,
              mine: true,
              users: [{ id: 7, name: "Test Person", dt: "2026-12-05T17:40:00Z" }],
            },
          ],
        },
      },
    });
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      const params = new URLSearchParams(String(init?.body));
      calls.push({ cmd: params.get("cmd"), params: Object.fromEntries(params.entries()) });
      switch (params.get("cmd")) {
        case "listCategories":
          return new Response(
            "<response><categories><category><ixCategory>1</ixCategory><sCategory>Bug</sCategory><nIconType>1</nIconType><fDeleted>false</fDeleted></category><category><ixCategory>2</ixCategory><sCategory>Feature</sCategory><nIconType>2</nIconType><fDeleted>false</fDeleted></category><category><ixCategory>3</ixCategory><sCategory>Old</sCategory><nIconType>1</nIconType><fDeleted>true</fDeleted></category></categories></response>",
          );
        case "listPriorities":
          return new Response(
            "<response><priorities><priority><ixPriority>2</ixPriority><sPriority>Normal</sPriority></priority><priority><ixPriority>1</ixPriority><sPriority>Urgent</sPriority></priority></priorities></response>",
          );
        case "listFixFors":
          return new Response(
            "<response><fixfors><fixfor><ixFixFor>1</ixFixFor><sFixFor>Undecided</sFixFor><fDeleted>false</fDeleted></fixfor><fixfor><ixFixFor>8</ixFixFor><sFixFor>Release 2</sFixFor><fDeleted>false</fDeleted></fixfor></fixfors></response>",
          );
        case "listLabels":
          return new Response(
            '<response><labels><label ixCaseLabel="7" name="Prio 0" description="Critical" color="cc0000" mggmOnly="1" /></labels></response>',
          );
        case "listCaseXtProjects":
          return new Response(
            '<response><xtProjects><xtProject uuid="{AAAA-1111}" name="Client -&gt; Main" /></xtProjects></response>',
          );
        case "search":
          if (params.get("cols")?.includes("falldetail")) {
            return new Response(
              `<response><cases><case><ixBug>42</ixBug><ixFixFor>8</ixFixFor><sFixFor>Release 2</sFixFor><labels><label ixCaseLabel="7" name="Prio 0" description="Critical" color="cc0000" mggmOnly="1" /></labels><events><event><ixBugEvent>501</ixBugEvent><sPerson>Sender</sPerson><dt>2026-12-05T16:00:00Z</dt><s>Original raw body</s><rgAttachments><attachment><sFileName>spec.pdf</sFileName><sURL>default.asp?pg=pgDownload&amp;ixAttachment=9</sURL></attachment></rgAttachments></event></events><falldetail><![CDATA[${fallDetailJson}]]></falldetail></case></cases></response>`,
            );
          }
          return new Response(
            '<response><cases><case ixBug="42"><ixBug>42</ixBug><sTitle>Case 42</sTitle><ixProject>12</ixProject><ixArea>1</ixArea><sProject>OPS</sProject><sStatus>Active</sStatus><fOpen>true</fOpen><ixPersonAssignedTo>7</ixPersonAssignedTo><sPersonAssignedTo>Dev</sPersonAssignedTo><ixPriority>1</ixPriority><sPriority>Urgent</sPriority><ixCategory>1</ixCategory><sCategory>Bug</sCategory><dtOpened>2026-12-01T00:00:00Z</dtOpened><dtCaseNotified></dtCaseNotified><dtLastUpdated>2026-12-05T00:00:00Z</dtLastUpdated><labels><label ixCaseLabel="7" name="Prio 0" description="Critical" color="cc0000" mggmOnly="1" /></labels></case></cases></response>',
          );
        default:
          return new Response("<response><ok/></response>");
      }
    });
    const api = new FogBugzApi("https://fogbugz.example/", fetch);
    const listed = await api.cases("tok", "42");
    expect(listed[0]?.labels).toEqual([
      { id: 7, name: "Prio 0", color: "cc0000", description: "Critical", mggmOnly: true },
    ]);

    const details = await api.caseDetails("tok", 42, true);
    expect(details.mostRecentEventFirst).toBe(true);
    expect(details.mggmView).toBe(true);
    expect(details.canChangeLabels).toBe(true);
    expect(details.allowEventReactions).toBe(true);
    expect(details.milestoneId).toBe(8);
    expect(details.parent?.title).toBe("Parent case");
    expect(details.subcases).toEqual([{ id: 55, readable: false, open: false }]);
    expect(details.notifications?.caseSnapshot).toBe("snap-case");
    expect(details.notifications?.events[0]?.notifiedAt).toBe("2026-12-05T17:00:00Z");
    expect(details.notifications?.events[0]?.undoUntil).toBe("2026-12-05T18:55:00Z");
    expect(details.hinweise?.metadatenVorschlag?.werte.falltitel).toBe("Improved title");
    expect(details.events[0]).toMatchObject({
      id: 501,
      text: "Revised plaintext email body",
      angepinnt: true,
      pinOrder: 1,
      editable: true,
      isEmail: true,
      ixEdit: 4,
      revisedBy: "Editor",
      canAddReaction: true,
      attachments: [
        {
          fileName: "spec.pdf",
          url: "https://fogbugz.example/default.asp?pg=pgDownload&ixAttachment=9",
        },
      ],
    });
    expect(details.events[0]?.reactions?.[0]?.key).toBe("+1");

    const sampleCase = {
      ...listed[0]!,
      editing: {
        operations: ["edit" as const, "assign" as const],
        latestEventId: 501,
        statusId: 1,
      },
    };
    expect(await api.caseOptions("tok", sampleCase, "priority", 7)).toEqual([
      { id: 1, name: "1 - Urgent" },
      { id: 2, name: "2 - Normal" },
    ]);
    expect(await api.caseOptions("tok", sampleCase, "category", 7)).toEqual([
      { id: 1, name: "Bug" },
      { id: 2, name: "Feature" },
    ]);
    expect(await api.caseOptions("tok", sampleCase, "milestone", 7)).toEqual([
      { id: 1, name: "Undecided" },
      { id: 8, name: "Release 2" },
    ]);
    expect(await api.caseOptions("tok", sampleCase, "labels", 7)).toEqual([
      { id: 7, name: "Prio 0", color: "cc0000", description: "Critical", mggmOnly: true },
    ]);
    expect(await api.caseOptions("tok", sampleCase, "xtProject", 7)).toEqual([
      { id: 1, name: "Client -> Main", value: "{AAAA-1111}" },
    ]);

    await api.updateCaseLabels("tok", 42, "add", [7]);
    await api.editBugEvent("tok", 501, "Updated", 4, true);
    await api.toggleBugEventReaction("tok", 501, "+1");
    await api.toggleBugEventPin("tok", 501, true);
    await api.toggleBugEventInternal("tok", 501, true);
    await api.confirmCaseNotification("tok", 42, 0, "snap-case");
    await api.restoreCaseNotification("tok", 42, 501, "snap-restore");
    expect(calls.slice(-7).map((entry) => entry.cmd)).toEqual([
      "addLabelsToCase",
      "editBugEvent",
      "toggleBugEventReaction",
      "toggleBugEventPin",
      "toggleBugEventInternal",
      "confirmCaseNotification",
      "restoreCaseNotification",
    ]);
  });

  it("supports multipart attachments, XT case search, XT timer lifecycle, event types, and caseAufwand", async () => {
    const requests: Array<{
      cmd: string | null;
      isFormData: boolean;
      fields: Record<string, string>;
      files: string[];
    }> = [];
    let unsupportedTimer = false;
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      let cmd: string | null = null;
      let isFormData = false;
      const fields: Record<string, string> = {};
      const files: string[] = [];
      if (init?.body instanceof FormData) {
        isFormData = true;
        for (const [key, val] of init.body.entries()) {
          if (typeof val === "string") fields[key] = val;
          else files.push(`${key}:${val.name}`);
        }
        cmd = fields.cmd ?? null;
      } else {
        const params = new URLSearchParams(String(init?.body));
        for (const [key, val] of params.entries()) fields[key] = val;
        cmd = params.get("cmd");
      }
      requests.push({ cmd, isFormData, fields, files });
      if (cmd === "searchXtCases") {
        return new Response(
          '<response><xtCases><xtCase ixBug="77" title="Target Feature" uuidXtProject="{XT-1}" sXtProject="Client &gt; Main" /></xtCases></response>',
        );
      }
      if (cmd === "listStatuses") {
        return new Response(
          "<response><statuses><status><ixStatus>15</ixStatus><sStatus>Feature Active</sStatus><ixCategory>2</ixCategory><fDeleted>false</fDeleted><fResolved>false</fResolved><iOrder>1</iOrder></status></statuses></response>",
        );
      }
      if (cmd === "edit") {
        return new Response(
          "<response><case><ixBug>42</ixBug><ixBugEventLatest>502</ixBugEventLatest><ixStatus>15</ixStatus><ixPersonAssignedTo>7</ixPersonAssignedTo><fOpen>true</fOpen></case></response>",
        );
      }
      if (cmd === "search" && fields.cols === "ixBug,fallaufwand") {
        return new Response(
          "<response><cases><case><ixBug>42</ixBug><fallaufwand><hrsBillableEst>10</hrsBillableEst><hrsCurrEst>12</hrsCurrEst><hrsXtTotal>6</hrsXtTotal><hrsXtBillable>5</hrsXtBillable><hrsXtCurrentMonthTotal>2</hrsXtCurrentMonthTotal><hrsXtCurrentMonthBillable>2</hrsXtCurrentMonthBillable><sAbrechnungsregeln>Monthly</sAbrechnungsregeln></fallaufwand></case></cases></response>",
        );
      }
      if (cmd === "search" && fields.cols === "ixBug,fallaufwand,falldetail") {
        const detailByCase: Record<string, Record<string, unknown>> = {
          "42": {
            fMggmView: true,
            fCaseFilesEnabled: true,
            uuidEffectiveXtProject: "{XT-1}",
            sEffectiveXtProject: "Client > Main",
            fShowXtStartButton: true,
            fCanStartXtTimer: true,
          },
          "43": {
            fMggmView: true,
            fCaseFilesEnabled: false,
            ixXtFall: 77,
            fShowXtStartButton: true,
            fCanStartXtTimer: false,
            sXtStartUnavailableReason: "No XT project",
          },
          "44": {
            fMggmView: false,
            fCaseFilesEnabled: false,
            uuidEffectiveXtProject: "{XT-1}",
            fShowXtStartButton: false,
            fCanStartXtTimer: false,
          },
        };
        const caseId = fields.q ?? "42";
        const falldetail = JSON.stringify(detailByCase[caseId] ?? {});
        return new Response(
          `<response><cases><case><ixBug>${caseId}</ixBug><fallaufwand><hrsBillableEst>10</hrsBillableEst><hrsCurrEst>12</hrsCurrEst><hrsXtTotal>6</hrsXtTotal><hrsXtBillable>5</hrsXtBillable><hrsXtCurrentMonthTotal>2</hrsXtCurrentMonthTotal><hrsXtCurrentMonthBillable>2</hrsXtCurrentMonthBillable><sAbrechnungsregeln>Monthly</sAbrechnungsregeln></fallaufwand><falldetail><![CDATA[${falldetail}]]></falldetail></case></cases></response>`,
        );
      }
      if (cmd === "search") {
        const falldetail = JSON.stringify({
          fMggmView: true,
          ixXtFall: 77,
          sXtFallTitle: "Target Feature",
          uuidEffectiveXtProject: "{XT-1}",
          sEffectiveXtProject: "Client > Main",
          fShowXtStartButton: true,
          fCanStartXtTimer: false,
          sXtStartUnavailableReason: "Desktop sync pending",
          eventsMeta: {
            "501": { evt: 2 },
          },
        });
        return new Response(
          `<response><cases><case><ixBug>42</ixBug><falldetail><![CDATA[${falldetail}]]></falldetail><events><event><ixBugEvent>501</ixBugEvent><evt>2</evt><sPerson>Dev</sPerson><dt>2026-12-05T10:00:00Z</dt><s></s></event></events></case></cases></response>`,
        );
      }
      if (cmd === "getActiveXtTimer") {
        if (unsupportedTimer) {
          return new Response('<response><error code="27">No such command</error></response>');
        }
        return new Response(
          `<response><activeXtTimer><![CDATA[${JSON.stringify({
            active: true,
            serverNow: "2026-12-05T19:30:00",
            uuidXtTime: "{TIME-1}",
            uuidXtProject: "{XT-1}",
            clientName: "MGGM",
            projectPath: "OPS > Core",
            projectLabel: "MGGM > OPS > Core",
            secondsActive: 125,
            minutesToday: 95,
            syncConfirmed: true,
            paused: false,
            activeTimers: 1,
            caseId: 77,
            caseTitle: "Target Feature",
          })}]]></activeXtTimer></response>`,
        );
      }
      if (cmd === "startXtTimer") {
        return new Response('<response><xtMutation>{"ok":true}</xtMutation></response>');
      }
      if (cmd === "stopActiveXtTimer") {
        return new Response(
          '<response><stoppedXtTimer stoppedCount="1" discardedShort="1" /></response>',
        );
      }
      throw new Error(`Unexpected cmd ${cmd}`);
    });
    const api = new FogBugzApi("https://fogbugz.example/", fetch);

    const details = await api.caseDetails("tok", 42, true);
    expect(details.xtFallId).toBe(77);
    expect(details.xtFallTitle).toBe("Target Feature");
    expect(details.effectiveXtProjectId).toBe("{XT-1}");
    expect(details.effectiveXtProjectName).toBe("Client > Main");
    expect(details.showXtStartButton).toBe(true);
    expect(details.canStartXtTimer).toBe(false);
    expect(details.xtStartUnavailableReason).toBe("Desktop sync pending");
    expect(details.events[0]?.eventType).toBe(2);

    const sampleCase = {
      id: 42,
      title: "Case 42",
      projectId: 12,
      projectName: "OPS",
      status: "1 ToDo",
      open: true,
      assignedTo: 7,
      assignedToName: "Dev",
      priority: "Normal",
      categoryId: 1,
      categoryName: "Bug",
      categoryIconType: 1,
      notifiedAt: null,
      updatedAt: null,
      editing: {
        operations: ["edit" as const, "assign" as const],
        latestEventId: 501,
        statusId: 1,
      },
    };

    expect(await api.caseOptions("tok", sampleCase, "xtCase", 7, { query: "Target" })).toEqual([
      {
        id: 77,
        name: "Target Feature",
        xtProjectUuid: "{XT-1}",
        xtProjectName: "Client > Main",
      },
    ]);
    expect(await api.caseOptions("tok", sampleCase, "status", 7, { categoryId: 2 })).toEqual([
      { id: 15, name: "Feature Active", resolved: false },
    ]);

    await api.writeCase(
      "tok",
      sampleCase,
      501,
      "edit",
      { sEvent: "With file", ixCategory: "2", ixStatus: "15" },
      [
        {
          name: "notes.txt",
          mimeType: "text/plain",
          contentBase64: Buffer.from("hello file", "utf8").toString("base64"),
        },
      ],
    );
    const editCall = requests.find((entry) => entry.cmd === "edit");
    expect(editCall?.isFormData).toBe(true);
    expect(editCall?.fields.nFileCount).toBe("1");
    expect(editCall?.files).toEqual(["File1:notes.txt"]);

    await expect(
      api.writeCase("tok", sampleCase, 501, "edit", { sEvent: "Bad" }, [
        { name: "empty.txt", mimeType: "text/plain", contentBase64: "" },
      ]),
    ).rejects.toMatchObject({ code: "case_action" });

    expect(await api.caseAufwand("tok", 42)).toMatchObject({
      hrsBillableEst: 10,
      hrsXtBillable: 5,
      sAbrechnungsregeln: "Monthly",
    });

    expect(await api.caseThreadSummary("tok", 42)).toMatchObject({
      aufwand: { hrsBillableEst: 10, hrsXtBillable: 5 },
      xtStart: { show: true, canStart: true, projectName: "Client > Main" },
      caseGitEnabled: true,
    });
    // Case without an XT project (43) and non-MGGM view (44) omit xtStart and report caseGitEnabled: false.
    expect(await api.caseThreadSummary("tok", 43)).toMatchObject({ caseGitEnabled: false });
    expect((await api.caseThreadSummary("tok", 43)).xtStart).toBeUndefined();
    expect(await api.caseThreadSummary("tok", 44)).toMatchObject({ caseGitEnabled: false });
    expect((await api.caseThreadSummary("tok", 44)).xtStart).toBeUndefined();

    const timer = await api.activeXtTimer("tok");
    expect(timer).toMatchObject({
      active: true,
      serverNow: "2026-12-05T19:30:00.000Z",
      uuidXtTime: "{TIME-1}",
      caseId: 77,
      secondsActive: 125,
      minutesToday: 95,
    });
    unsupportedTimer = true;
    expect((await api.activeXtTimer("tok")).active).toBe(false);

    await api.startXtTimer("tok", 42, "req-1");
    await api.stopActiveXtTimer("tok", "{TIME-1}");
    expect(requests.slice(-2).map((entry) => entry.cmd)).toEqual([
      "startXtTimer",
      "stopActiveXtTimer",
    ]);
  });

  it("validates multipart attachments, resolved-case status switches, XT timer edge cases, and empty XML evt tags", async () => {
    let timerMode:
      | "code13"
      | "code3"
      | "badJson"
      | "missingNode"
      | "emptyServerNow"
      | "badServerNow"
      | "pausedConflict" = "code13";
    let failWriteWithCode10 = false;
    const capturedFiles: Array<{ field: string; name: string; type: string; size: number }> = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      const fields: Record<string, string> = {};
      if (init?.body instanceof FormData) {
        for (const [key, val] of init.body.entries()) {
          if (typeof val === "string") fields[key] = val;
          else {
            capturedFiles.push({ field: key, name: val.name, type: val.type, size: val.size });
          }
        }
      } else {
        for (const [key, val] of new URLSearchParams(String(init?.body)).entries()) {
          fields[key] = val;
        }
      }
      const cmd = fields.cmd ?? "";
      if (cmd === "listStatuses") {
        return new Response(
          `<response><statuses>
            <status><ixStatus>1</ixStatus><sStatus>Active</sStatus><ixCategory>1</ixCategory><fDeleted>false</fDeleted><fResolved>false</fResolved><iOrder>1</iOrder></status>
            <status><ixStatus>2</ixStatus><sStatus>Resolved (Fixed)</sStatus><ixCategory>1</ixCategory><fDeleted>false</fDeleted><fResolved>true</fResolved><iOrder>2</iOrder></status>
            <status><ixStatus>3</ixStatus><sStatus>Resolved (Duplicate)</sStatus><ixCategory>1</ixCategory><fDeleted>false</fDeleted><fResolved>true</fResolved><iOrder>3</iOrder></status>
          </statuses></response>`,
        );
      }
      if (cmd === "edit" || cmd === "startXtTimer" || cmd === "stopActiveXtTimer") {
        if (failWriteWithCode10) {
          return new Response('<response><error code="10">Validation failed</error></response>');
        }
        return new Response(
          `<response><case><ixBug>42</ixBug><ixBugEventLatest>502</ixBugEventLatest><ixStatus>1</ixStatus><ixPersonAssignedTo>7</ixPersonAssignedTo><fOpen>true</fOpen></case></response>`,
        );
      }
      if (cmd === "getActiveXtTimer") {
        if (timerMode === "code13") {
          return new Response('<response><error code="13">No permission</error></response>');
        }
        if (timerMode === "code3") {
          return new Response('<response><error code="3">Not logged on</error></response>');
        }
        if (timerMode === "badJson") {
          return new Response("<response><activeXtTimer>{invalid</activeXtTimer></response>");
        }
        if (timerMode === "missingNode") {
          return new Response("<response></response>");
        }
        if (timerMode === "emptyServerNow") {
          return new Response(
            `<response><activeXtTimer><![CDATA[${JSON.stringify({
              active: false,
              serverNow: "   ",
            })}]]></activeXtTimer></response>`,
          );
        }
        if (timerMode === "badServerNow") {
          return new Response(
            `<response><activeXtTimer><![CDATA[${JSON.stringify({
              active: false,
              serverNow: "not-a-timestamp",
            })}]]></activeXtTimer></response>`,
          );
        }
        return new Response(
          `<response><activeXtTimer><![CDATA[${JSON.stringify({
            active: true,
            serverNow: "2026-12-05T19:30:00Z",
            uuidXtTime: "{TIME-2}",
            paused: true,
            activeTimers: 2,
            secondsActive: -5,
            minutesToday: 1e30,
            stopUnavailableReason: "Active timer is locked on desktop",
          })}]]></activeXtTimer></response>`,
        );
      }
      if (cmd === "search") {
        const falldetail = JSON.stringify({
          sXtZielFehler: "Target XT case has no XT project",
        });
        return new Response(
          `<response><cases><case><ixBug>42</ixBug><falldetail><![CDATA[${falldetail}]]></falldetail><events>
            <event><ixBugEvent>601</ixBugEvent><evt>2</evt><sPerson>Dev</sPerson><dt>2026-12-05T10:00:00Z</dt><s></s></event>
            <event><ixBugEvent>602</ixBugEvent><evt>   </evt><sPerson>Dev</sPerson><dt>2026-12-05T10:01:00Z</dt><s>Text</s></event>
          </events></case></cases></response>`,
        );
      }
      throw new Error(`Unexpected cmd ${cmd}`);
    });
    const api = new FogBugzApi("https://fogbugz.example/", fetch);

    const resolvedCase = {
      id: 42,
      title: "Resolved 42",
      projectId: 12,
      projectName: "OPS",
      status: "Resolved (Fixed)",
      open: true,
      assignedTo: 7,
      assignedToName: "Dev",
      priority: "Normal",
      categoryId: 1,
      categoryName: "Bug",
      categoryIconType: 1,
      notifiedAt: null,
      updatedAt: null,
      editing: {
        operations: ["edit" as const, "assign" as const, "reactivate" as const, "close" as const],
        latestEventId: 501,
        statusId: 2,
      },
    };
    expect(await api.caseOptions("tok", resolvedCase, "status", 7)).toEqual([
      { id: 1, name: "Active", resolved: false },
      { id: 2, name: "Resolved (Fixed)", resolved: true },
      { id: 3, name: "Resolved (Duplicate)", resolved: true },
    ]);

    // Multi-file upload + MIME fallback to application/octet-stream.
    await api.writeCase("tok", resolvedCase, 501, "edit", { sEvent: "Two files" }, [
      {
        name: "a.txt",
        mimeType: "text/plain",
        contentBase64: Buffer.from("one", "utf8").toString("base64"),
      },
      {
        name: "b.bin",
        mimeType: "invalid-mime",
        contentBase64: Buffer.from("two", "utf8").toString("base64"),
      },
    ]);
    expect(capturedFiles).toEqual([
      { field: "File1", name: "a.txt", type: "text/plain", size: 3 },
      { field: "File2", name: "b.bin", type: "application/octet-stream", size: 3 },
    ]);

    // Strict Base64 length/padding and filename validation.
    for (const invalid of [
      { name: "bad-len.txt", mimeType: "text/plain", contentBase64: "AAAAA" },
      { name: "bad-pad.txt", mimeType: "text/plain", contentBase64: "YQ=" },
      {
        name: "../../etc/passwd",
        mimeType: "text/plain",
        contentBase64: Buffer.from("x").toString("base64"),
      },
      {
        name: "null\x00byte.txt",
        mimeType: "text/plain",
        contentBase64: Buffer.from("x").toString("base64"),
      },
    ]) {
      await expect(
        api.writeCase("tok", resolvedCase, 501, "edit", { sEvent: "Bad" }, [invalid]),
      ).rejects.toMatchObject({ code: "case_action" });
    }

    // Single-file (>25 MiB) and total (>50 MiB) limits.
    const over25MiB = Buffer.alloc(25 * 1024 * 1024 + 3, 65).toString("base64");
    await expect(
      api.writeCase("tok", resolvedCase, 501, "edit", { sEvent: "Too large" }, [
        { name: "huge.bin", mimeType: "application/octet-stream", contentBase64: over25MiB },
      ]),
    ).rejects.toMatchObject({ code: "case_action" });
    const twentyMiB = Buffer.alloc(20 * 1024 * 1024, 65).toString("base64");
    await expect(
      api.writeCase("tok", resolvedCase, 501, "edit", { sEvent: "Total too large" }, [
        { name: "p1.bin", mimeType: "application/octet-stream", contentBase64: twentyMiB },
        { name: "p2.bin", mimeType: "application/octet-stream", contentBase64: twentyMiB },
        { name: "p3.bin", mimeType: "application/octet-stream", contentBase64: twentyMiB },
      ]),
    ).rejects.toMatchObject({ code: "case_action" });

    // XML code 10 maps to case_action for write commands.
    failWriteWithCode10 = true;
    await expect(
      api.writeCase("tok", resolvedCase, 501, "edit", { sEvent: "Err" }),
    ).rejects.toMatchObject({ code: "case_action" });
    await expect(api.startXtTimer("tok", 42, "req-10")).rejects.toMatchObject({
      code: "case_action",
    });
    await expect(api.stopActiveXtTimer("tok", "{TIME-1}")).rejects.toMatchObject({
      code: "case_action",
    });
    failWriteWithCode10 = false;

    // Active XT timer edge cases.
    timerMode = "code13";
    expect((await api.activeXtTimer("tok")).active).toBe(false);
    timerMode = "code3";
    await expect(api.activeXtTimer("tok")).rejects.toMatchObject({ code: "authentication" });
    timerMode = "badJson";
    await expect(api.activeXtTimer("tok")).rejects.toMatchObject({ code: "response" });
    timerMode = "missingNode";
    await expect(api.activeXtTimer("tok")).rejects.toMatchObject({ code: "response" });
    timerMode = "emptyServerNow";
    const fallbackNow = await api.activeXtTimer("tok");
    expect(fallbackNow.active).toBe(false);
    expect(Number.isNaN(Date.parse(fallbackNow.serverNow))).toBe(false);
    timerMode = "badServerNow";
    await expect(api.activeXtTimer("tok")).rejects.toMatchObject({ code: "response" });
    timerMode = "pausedConflict";
    const paused = await api.activeXtTimer("tok");
    expect(paused).toMatchObject({
      active: true,
      paused: true,
      activeTimers: 2,
      stopUnavailableReason: "Active timer is locked on desktop",
    });
    expect(paused.secondsActive).toBeUndefined();
    expect(paused.minutesToday).toBeUndefined();

    // caseDetails: sXtZielFehler, XML <evt> fallback without eventsMeta, and empty <evt> not coerced to 0.
    const details = await api.caseDetails("tok", 42, true);
    expect(details.xtZielFehler).toBe("Target XT case has no XT project");
    expect(details.events[0]?.eventType).toBe(2);
    expect(details.events[1]?.eventType).toBeUndefined();
  });

  it("decodes double-encoded attachment URLs, extracts attachmentId, and enforces safe authenticated downloads", async () => {
    const pngBytes = Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    const calls: Array<{
      url: string;
      cookie: string | null;
      redirect: string | undefined;
    }> = [];
    let downloadMode: "ok" | "blank200" | "redirect" | "oversizeHeader" | "status403" = "ok";

    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const target = String(input);
      if (target.endsWith("/api.asp")) {
        return new Response(
          `<response><cases><case><ixBug>42</ixBug><events><event><ixBugEvent>601</ixBugEvent><sPerson>Dev</sPerson><dt>2026-12-07T02:11:00Z</dt><s>![shot](shot.png)</s><rgAttachments><attachment><sFileName>shot.png</sFileName><sURL>default.asp?pg=pgDownload&amp;amp;pgType=pgFile&amp;amp;ixBugEvent=601&amp;amp;ixAttachment=77&amp;amp;sFileName=shot.png&amp;amp;sTicket=secret-ticket&amp;amp;token=leaked-token</sURL></attachment><attachment><sFileName>evil.png</sFileName><sURL>https://evil.example/default.asp?pg=pgDownload&amp;pgType=pgFile&amp;ixAttachment=88</sURL></attachment></rgAttachments></event></events></case></cases></response>`,
        );
      }
      const headers = new Headers(init?.headers);
      calls.push({ url: target, cookie: headers.get("cookie"), redirect: init?.redirect });
      if (downloadMode === "blank200") {
        return new Response(" ", { status: 200, headers: { "content-type": "text/html" } });
      }
      if (downloadMode === "redirect") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://evil.example/steal" },
        });
      }
      if (downloadMode === "oversizeHeader") {
        return new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-disposition": 'attachment; filename="huge.bin"',
            "content-length": String(60 * 1024 * 1024),
          },
        });
      }
      if (downloadMode === "status403") {
        return new Response("denied", { status: 403 });
      }
      return new Response(pngBytes, {
        status: 200,
        headers: {
          "content-type": "image/png",
          "content-disposition": 'inline; filename="shot.png"',
        },
      });
    });

    const api = new FogBugzApi("https://fogbugz.example/", fetch);
    const details = await api.caseDetails("tok", 42, false);
    expect(details.events[0]?.attachments).toEqual([
      {
        fileName: "shot.png",
        attachmentId: 77,
        url: "https://fogbugz.example/default.asp?ixAttachment=77&ixBugEvent=601&pg=pgDownload&pgType=pgFile&sFileName=shot.png",
      },
    ]);

    const okResult = await api.downloadAttachment(
      "session-cookie-value",
      "default.asp?pg=pgDownload&amp;pgType=pgFile&amp;ixAttachment=77&amp;sFileName=shot.png&amp;token=caller-token&amp;sTicket=caller-ticket",
    );
    expect(okResult).toMatchObject({ ok: true, contentType: "image/png" });
    if (okResult.ok) expect(Array.from(okResult.bytes)).toEqual(Array.from(pngBytes));
    expect(calls.at(-1)).toEqual({
      url: "https://fogbugz.example/default.asp?ixAttachment=77&pg=pgDownload&pgType=pgFile&sFileName=shot.png",
      cookie: "fbToken=session-cookie-value",
      redirect: "manual",
    });

    // Reject SSRF, disallowed pgType, unknown/duplicate params, and bad references before fetch.
    const countBeforeRejects = calls.length;
    for (const badUrl of [
      "https://foreign.example/default.asp?pg=pgDownload&pgType=pgFile&ixAttachment=77",
      "https://fogbugz.example/api.asp?pg=pgDownload&pgType=pgFile&ixAttachment=77",
      "https://fogbugz.example/default.asp?pg=pgDownload&pgType=pgSourceControlScript&ixAttachment=77",
      "https://fogbugz.example/default.asp?pg=pgDownload&pgType=pgFile&ixAttachment=abc",
      "https://fogbugz.example/default.asp?pg=pgDownload&pgType=pgFile&ixAttachment=77&cmd=edit",
      "https://fogbugz.example/default.asp?pg=pgDownload&pg=pgAdmin&pgType=pgFile&ixAttachment=77",
      "https://fogbugz.example/default.asp?pg=pgDownload&pgType=pgAttachment&ixBugEvent=601",
    ]) {
      expect(await api.downloadAttachment("session-cookie-value", badUrl)).toEqual({
        ok: false,
        reason: "invalid_url",
      });
    }
    expect(calls.length).toBe(countBeforeRejects);

    // Denied/missing downloads return HTTP 200 without Content-Disposition in FogBugz.
    downloadMode = "blank200";
    expect(
      await api.downloadAttachment("session-cookie-value", details.events[0]!.attachments![0]!.url),
    ).toEqual({
      ok: false,
      reason: "not_found",
    });

    // Redirects are never followed and map to unauthorized for single cookie refresh.
    downloadMode = "redirect";
    expect(
      await api.downloadAttachment("session-cookie-value", details.events[0]!.attachments![0]!.url),
    ).toEqual({
      ok: false,
      reason: "unauthorized",
    });

    downloadMode = "status403";
    expect(
      await api.downloadAttachment("session-cookie-value", details.events[0]!.attachments![0]!.url),
    ).toEqual({
      ok: false,
      reason: "unauthorized",
    });

    downloadMode = "oversizeHeader";
    expect(
      await api.downloadAttachment("session-cookie-value", details.events[0]!.attachments![0]!.url),
    ).toEqual({
      ok: false,
      reason: "too_large",
    });
  });
});
