import { diagonalsImage } from "../../lib/diagonals";
import { SignInArt } from "../login/sign-in-art";
import { Brand } from "../components/brand";
import { Language } from "../components/language";
import { AcceptInvitation } from "./accept";

/** Where the link of an invitation leads. */
export default function InvitationPage() {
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
          <AcceptInvitation />
        </div>
      </main>
    </>
  );
}
