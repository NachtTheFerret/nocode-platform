import { describe, expect, it } from "vitest";

import { gitLabProject, messageOf } from "#src/projects/gitlab-requests";

describe("a project of GitLab (ADR 0029)", () => {
  it("is asked under /api/v4 of its server, its path encoded, subgroups included", () => {
    expect(gitLabProject("https://gitlab.com/equipe/boutique.git")).toEqual({
      api: new URL("https://gitlab.com/api/v4/projects/equipe%2Fboutique/"),
      path: "equipe/boutique",
    });
    const own = gitLabProject("https://me:secret@git.example.com:8443/equipe/web/boutique/");
    expect(own.api.href).toBe(
      "https://git.example.com:8443/api/v4/projects/equipe%2Fweb%2Fboutique/",
    );
    // The credentials of an address never reach the API's address.
    expect(own.api.href).not.toContain("secret");
  });

  it("refuses an address that names no project", () => {
    expect(() => gitLabProject("https://gitlab.com/equipe")).toThrow(
      expect.objectContaining({ statusCode: 409, problem: "invalid" }),
    );
  });
});

describe("what GitLab says when it refuses", () => {
  const answer = (status: number, text: string | null) => ({
    status,
    headers: new Headers(),
    text,
  });

  it("is its message, a text, a list of texts or texts by field, or the scope a token lacks", () => {
    expect(messageOf(answer(422, '{"message":"Branch cannot be merged"}'))).toBe(
      "Branch cannot be merged",
    );
    expect(
      messageOf(answer(409, '{"message":["Another open merge request already exists: !3"]}')),
    ).toBe("Another open merge request already exists: !3");
    expect(messageOf(answer(400, '{"message":{"title":["is too long"]}}'))).toBe(
      "title is too long",
    );
    expect(
      messageOf(
        answer(
          403,
          '{"error":"insufficient_scope","error_description":"The request requires higher privileges than provided by the access token."}',
        ),
      ),
    ).toBe("The request requires higher privileges than provided by the access token.");
  });

  it("is its status when it gives no words", () => {
    expect(messageOf(answer(405, "<html>Method Not Allowed</html>"))).toBe("HTTP 405");
    expect(messageOf(answer(403, '{"error":"forbidden"}'))).toBe("forbidden");
  });
});
