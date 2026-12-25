import { useState } from "react";
import { toast } from "sonner";
import { useAuth } from "../lib/auth";
import { Logo } from "../components/layout";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Spinner,
} from "../components/ui";

export function LoginPage() {
  const { login } = useAuth();
  const [key, setKey] = useState("");
  const [pending, setPending] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPending(true);
    try {
      await login(key);
      toast.success("Signed in");
    } catch (err: any) {
      toast.error(err.message || "Login failed");
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader className="space-y-3">
          <Logo />
          <div>
            <CardTitle>Sign in</CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              Paste a merchant API key. Run <code>npm run seed</code> locally to
              generate one in <code>data/demo-key.json</code>.
            </p>
          </div>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={submit}>
            <div className="space-y-1">
              <Label htmlFor="api-key">API key</Label>
              <Input
                id="api-key"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder="sk_test_..."
                autoFocus
              />
            </div>
            <Button type="submit" disabled={pending} className="w-full">
              {pending ? <Spinner /> : "Continue"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
