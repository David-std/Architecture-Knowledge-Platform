import { diagonalsImage } from "../../lib/diagonals";
import { SignInArt } from "../login/sign-in-art";
import { Brand } from "../components/brand";
import { Language } from "../components/language";
import { ChoosePassword } from "./choose";

/** Where the link of whoever forgot their password leads. */
export default function PasswordPage() {
  return (
    <>
      <div
        className="sign-in-lines"
        aria-hidden="true"
        style={{ backgroundImage: diagonalsImage() }}
      />
      <main className="sign-in">
        <SignInArt />
        <div className="sign-in-panel">
          <div className="sign-in-brand">
            <Brand />
            <Language />
          </div>
          <ChoosePassword />
        </div>
      </main>
    </>
  );
}
