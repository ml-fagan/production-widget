"use client";

import { useState } from "react";
import { signInWithEmailAndPassword, signInWithPopup, signOut } from "firebase/auth";
import { auth, googleProvider, firebaseConfigured } from "../lib/firebaseClient.js";
import "./shared.css";

/**
 * Who's making a change. The feed itself stays behind the shared staff
 * password — this only identifies the person, so an edit to the schedule or a
 * material order carries a name.
 *
 * Email and password, matching Decorflow: the team already has accounts and
 * shouldn't need a second identity. Google remains for anyone who's linked one.
 *
 * On tokens since 7 December. The `brand` prop every board still passes is
 * ignored now and kept only so those boards keep compiling: all thirteen were
 * handing over the same warm palette plus `blue: "#004CFB"`, which is where a
 * good part of the app's electric blue was coming from. The prop goes when
 * the last board converts and can stop building one.
 */
export default function SignIn({ user, note }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  if (!firebaseConfigured()) {
    return (
      <div className="si-note">Sign-in not configured — changes can&apos;t be recorded.</div>
    );
  }

  const signIn = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signInWithEmailAndPassword(auth(), email.trim(), password);
      setOpen(false);
      setPassword("");
    } catch {
      setError("Incorrect email or password.");
    } finally {
      setBusy(false);
    }
  };

  const signInGoogle = async () => {
    setBusy(true);
    setError(null);
    try {
      await signInWithPopup(auth(), googleProvider);
      setOpen(false);
    } catch {
      setError("Google sign in failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="si">
      {note && <div className="si-note">{note}</div>}
      {user ? (
        <>
          <span>{user.email}</span>{" "}
          <button className="si-who" onClick={() => signOut(auth())}>
            sign out
          </button>
        </>
      ) : !open ? (
        <button className="si-open" onClick={() => setOpen(true)}>
          Sign in to make changes
        </button>
      ) : (
        <form className="si-form" onSubmit={signIn}>
          <p className="si-lede">Use your Decorflow login</p>
          <input
            className="si-field"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@decorsystems.com.au"
            autoComplete="username"
          />
          <input
            className="si-field"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
            autoComplete="current-password"
          />
          <button className="si-go" type="submit" disabled={busy || !email || !password}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
          <button className="si-alt" type="button" onClick={signInGoogle} disabled={busy}>
            Continue with Google
          </button>
          {error && <div className="si-bad">{error}</div>}
        </form>
      )}
    </div>
  );
}
