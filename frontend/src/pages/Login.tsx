import axios from "axios";
import { FormEvent, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { destinoInicial } from "../auth/destinoInicial";
import { estaNoApp } from "../lib/desktop";
import { CartaoAcesso } from "../components/auth/CartaoAcesso";
import { BotaoMostrarSenha } from "../components/ui/BotaoMostrarSenha";

export function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [senhaVisivel, setSenhaVisivel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { login } = useAuth();
  const navigate = useNavigate();

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      const { data } = await axios.post("/api/auth/login", { email, password });
      login(data.token, data.user);
      // No CaxHub Desktop a janela é só a flutuante: o sistema completo abre no navegador. Fora dele, o destino depende do papel (conta de TV vai ao painel).
      navigate(estaNoApp() ? "/flutuante" : destinoInicial(data.user?.role));
    } catch (err: any) {
      // 403 = a senha não é o problema (inativo, convite pendente, acesso desabilitado no ERP): mostra o motivo do servidor.
      const motivo = err.response?.status === 403 ? err.response.data?.error : null;
      setError(motivo ?? "Credenciais inválidas");
    }
  }

  return (
    <CartaoAcesso>
      <h1 className="mb-6 font-display text-2xl font-bold text-foreground">Entrar</h1>
      <form onSubmit={handleSubmit} className="space-y-4">
        <label className="block">
          <span className="mb-1.5 block text-[11.5px] text-muted">Email</span>
          <input
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            type="email"
            autoComplete="username"
            autoFocus
            placeholder="seu.email@empresa.com"
            required
            className="w-full rounded-md border border-border bg-surface px-3 py-2.5 text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-[11.5px] text-muted">Senha</span>
          <div className="relative">
            <input
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              type={senhaVisivel ? "text" : "password"}
              autoComplete="current-password"
              required
              className="w-full rounded-md border border-border bg-surface px-3 py-2.5 pr-10 text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <BotaoMostrarSenha visivel={senhaVisivel} onAlternar={() => setSenhaVisivel((v) => !v)} />
          </div>
        </label>
        {error && <p className="text-[12.5px] text-destructive">{error}</p>}
        <button
          type="submit"
          className="w-full rounded-md bg-primary py-3 font-mono text-[12.5px] font-semibold uppercase tracking-wide text-primary-foreground transition hover:brightness-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Entrar
        </button>
      </form>
    </CartaoAcesso>
  );
}
