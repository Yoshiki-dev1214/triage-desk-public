import { NextRequest, NextResponse } from "next/server";

// スタッフ画面（`/`）、スタッフAPI（`/api/staff/*`）、および
// スタッフダッシュボード専用機能（`/api/triage`、`/api/reply`）は
// 入居者名・連絡先・相談内容・returnTokenを含む案件データを扱う、または
// スタッフのみが呼ぶ想定の機能のため、Basic認証で保護する。
// 入居者向けのチャット画面（`/chat/*`）とそのAPI（`/api/chat/*`）、
// システム用のcron（`/api/cron/*`）はこのproxyの対象外にする
// （それぞれreturnToken/Same-Origin/Rate LimitとCRON_SECRETで別途保護する）。
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function unauthorized(): NextResponse {
  return new NextResponse("認証が必要です", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="TriageDesk Staff"' },
  });
}

export function proxy(request: NextRequest): NextResponse {
  const username = process.env.STAFF_USERNAME;
  const password = process.env.STAFF_PASSWORD;

  // 認証情報が未設定の環境では、認証なしで公開してしまうより
  // アクセス不能にする方が安全なのでフェイルクローズする。
  if (!username || !password) {
    return new NextResponse(
      "スタッフ認証が設定されていません（STAFF_USERNAME / STAFF_PASSWORD）",
      { status: 503 }
    );
  }

  const authHeader = request.headers.get("authorization");
  if (authHeader?.startsWith("Basic ")) {
    let decoded: string;
    try {
      decoded = atob(authHeader.slice(6));
    } catch {
      return unauthorized();
    }
    const sepIndex = decoded.indexOf(":");
    if (sepIndex !== -1) {
      const user = decoded.slice(0, sepIndex);
      const pass = decoded.slice(sepIndex + 1);
      if (timingSafeEqual(user, username) && timingSafeEqual(pass, password)) {
        return NextResponse.next();
      }
    }
  }

  return unauthorized();
}

export const config = {
  matcher: ["/", "/api/staff/:path*", "/api/triage", "/api/reply"],
};
