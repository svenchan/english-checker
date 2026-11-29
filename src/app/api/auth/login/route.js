import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import {
  createSession,
  findTeacherByUsername,
  setSessionCookie
} from "@/lib/auth";
import { loginResult } from "@/lib/loginResponse";

async function readCredentials(request) {
  const contentType = request.headers.get("content-type") || "";

  if (contentType.includes("application/json")) {
    const body = await request.json();
    return {
      username: typeof body.username === "string" ? body.username.trim() : "",
      password: typeof body.password === "string" ? body.password : ""
    };
  }

  const formData = await request.formData();
  const username = formData.get("username");
  const password = formData.get("password");
  return {
    username: typeof username === "string" ? username.trim() : "",
    password: typeof password === "string" ? password : ""
  };
}

function acceptsJson(request) {
  const contentType = request.headers.get("content-type") || "";
  return contentType.includes("application/json");
}

function toResponse(request, result) {
  if (result.kind === "json") {
    return NextResponse.json(result.body, { status: result.status });
  }
  return NextResponse.redirect(new URL(result.path, request.url), result.status);
}

export async function POST(request) {
  const asJson = acceptsJson(request);
  const { username, password } = await readCredentials(request);

  if (!username || !password) {
    return toResponse(request, loginResult({ asJson, ok: false }));
  }

  const teacher = await findTeacherByUsername(username);
  if (!teacher) {
    return toResponse(request, loginResult({ asJson, ok: false }));
  }

  const passwordMatches = await bcrypt.compare(password, teacher.password_hash);
  if (!passwordMatches) {
    return toResponse(request, loginResult({ asJson, ok: false }));
  }

  const sessionId = await createSession(teacher.id);
  const response = toResponse(request, loginResult({ asJson, ok: true }));
  setSessionCookie(response, sessionId);
  return response;
}
