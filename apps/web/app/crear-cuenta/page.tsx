import { redirect } from "next/navigation";
import { t } from "../../lib/i18n";
import { diagonalsImage } from "../../lib/diagonals";
import { signInMethods } from "../../lib/sign-in";
import { Brand } from "../components/brand";
import { Language } from "../components/language";
import { SignInArt } from "../login/sign-in-art";
import { SignUpForm } from "./form";

/** An account for someone who comes without an invitation, where it is open. */
export default async function SignUpPage() {
  if (!(await signInMethods()).signUp.enabled) redirect("/login");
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
          <h1>{t("Crear tu cuenta")}</h1>
          <p className="sign-in-lead">
            {t(
              "Con ella tendrás tu organización y tu primera base, solo tuyas hasta que invites a alguien.",
            )}
          </p>
          <SignUpForm />
          <p className="sign-in-other">
            {t("¿Ya tienes cuenta?")} <a href="/login">{t("Entrar")}</a>
          </p>
        </div>
      </main>
    </>
  );
}
