export default async function LoginPage(props) {
  const searchParams = await props.searchParams;
  const failed = searchParams?.error === "1";

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
      <form
        action="/api/auth/login"
        method="post"
        className="w-full max-w-sm rounded-lg border border-slate-200 bg-white p-6"
      >
        <h1 className="text-lg font-bold text-slate-900">先生ログイン</h1>
        <p className="mt-1 text-sm text-slate-600">
          提出履歴を見るにはサインインしてください。
        </p>

        <div className="mt-5">
          <label htmlFor="username" className="text-sm font-medium text-slate-700">
            ユーザー名
          </label>
          <input
            id="username"
            name="username"
            type="text"
            autoComplete="username"
            required
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div className="mt-4">
          <label htmlFor="password" className="text-sm font-medium text-slate-700">
            パスワード
          </label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        {failed && (
          <p className="mt-3 text-sm text-red-600" role="alert">
            ユーザー名かパスワードが正しくありません。
          </p>
        )}

        <button
          type="submit"
          className="mt-5 flex w-full items-center justify-center rounded-md bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-700"
        >
          ログイン
        </button>
      </form>
    </main>
  );
}
