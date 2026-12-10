import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import { Loader2, User, Mail, Key, Save, Archive, History, Sparkles, Activity } from "lucide-react";
import { ExecutionNotificationSettings } from "@/components/ExecutionNotificationSettings";
import { ProgramAccessHub } from "@/components/ProgramAccessHub";
import { ProgramNotificationSettings } from "@/components/ProgramNotificationSettings";
import { ProgramCalendarSync } from "@/components/ProgramCalendarSync";
import { Ui2PageHeader } from "@/components/Ui2PageHeader";
import { useUiMode } from "@/components/UiModeProvider";
import { getErrorMessage } from "@/lib/errorMessage";

const Profile = () => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const { toast } = useToast();
  const { isUi2 } = useUiMode();

  useEffect(() => {
    loadProfile();
  }, []);

  const loadProfile = async () => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not authenticated");

      const { data: profile, error } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", user.id)
        .single();

      if (error) throw error;

      if (profile) {
        setFirstName(profile.first_name);
        setLastName(profile.last_name);

        const authEmail = user.email?.trim() || profile.email;
        setEmail(authEmail);

        if (user.email && profile.email !== user.email) {
          const { error: syncError } = await supabase
            .from("profiles")
            .update({ email: user.email })
            .eq("id", user.id);

          if (syncError) {
            console.error("Could not sync profile email from auth:", syncError);
          }
        }
      }
    } catch (error: unknown) {
      toast({
        title: "Error loading profile",
        description: getErrorMessage(error),
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const handleSaveProfile = async () => {
    setSaving(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not authenticated");

      const requestedEmail = email.trim();
      if (!requestedEmail) throw new Error("Email is required");

      let authoritativeEmail = user.email?.trim() || requestedEmail;
      let emailConfirmationPending = false;

      if (
        requestedEmail.toLowerCase() !== (user.email?.trim().toLowerCase() ?? "")
      ) {
        const { data: emailUpdate, error: emailError } = await supabase.auth.updateUser({
          email: requestedEmail,
        });

        if (emailError) throw emailError;

        authoritativeEmail =
          emailUpdate.user?.email?.trim() ||
          user.email?.trim() ||
          requestedEmail;
        emailConfirmationPending =
          authoritativeEmail.toLowerCase() !== requestedEmail.toLowerCase();
      }

      const { error } = await supabase
        .from("profiles")
        .update({
          first_name: firstName.trim(),
          last_name: lastName.trim(),
          email: authoritativeEmail,
        })
        .eq("id", user.id);

      if (error) throw error;

      setFirstName(firstName.trim());
      setLastName(lastName.trim());
      setEmail(authoritativeEmail);

      toast({
        title: emailConfirmationPending ? "Confirm your new email" : "Profile updated",
        description: emailConfirmationPending
          ? "A confirmation was requested for the new account email. Until it is confirmed, GOALS will continue using your current sign-in email for account and execution emails."
          : "Your profile has been saved successfully.",
      });
    } catch (error: unknown) {
      toast({
        title: "Error saving profile",
        description: getErrorMessage(error),
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleChangePassword = async () => {
    if (newPassword !== confirmPassword) {
      toast({
        title: "Passwords don't match",
        description: "Please make sure both passwords are the same.",
        variant: "destructive",
      });
      return;
    }

    if (newPassword.length < 6) {
      toast({
        title: "Password too short",
        description: "Password must be at least 6 characters long.",
        variant: "destructive",
      });
      return;
    }

    setChangingPassword(true);
    try {
      const { error } = await supabase.auth.updateUser({
        password: newPassword,
      });

      if (error) throw error;

      toast({
        title: "Password changed",
        description: "Your password has been updated successfully.",
      });
      setNewPassword("");
      setConfirmPassword("");
    } catch (error: unknown) {
      toast({
        title: "Error changing password",
        description: getErrorMessage(error),
        variant: "destructive",
      });
    } finally {
      setChangingPassword(false);
    }
  };

  if (loading) {
    return (
      <div className={`min-h-screen ${isUi2 ? "pt-28 pb-16" : "pt-20 pb-12"} flex items-center justify-center`}>
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className={`min-h-screen ${isUi2 ? "pt-28 pb-16" : "pt-20 pb-12"} font-poppins`}>
      <div className="container mx-auto px-4 max-w-4xl">
        {isUi2 ? (
          <Ui2PageHeader
            eyebrow="Account settings"
            title="Your Profile"
            description="Manage your identity, program access, notifications, calendar and account settings in one place."
            icon={User}
          />
        ) : (
          <div className="text-center mb-12 animate-fade-in">
            <h1 className="text-5xl md:text-6xl font-bold mb-6">
              <span className="bg-gradient-to-r from-primary via-secondary to-accent bg-clip-text text-transparent">
                Your Profile
              </span>
            </h1>
            <p className="text-xl text-muted-foreground">
              Manage your personal information and account settings
            </p>
          </div>
        )}

        <div className="space-y-6">
          <Card className="bg-card border-border">
            <CardContent className="flex flex-col gap-3 py-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-3">
                <div className="rounded-lg bg-primary/10 p-2"><Activity className="h-5 w-5 text-primary" /></div>
                <div><p className="font-semibold">Resource usage</p><p className="text-sm text-muted-foreground">Review your AI activity and monthly resource limits.</p></div>
              </div>
              <Button asChild variant="outline"><Link to="/usage">View my usage</Link></Button>
            </CardContent>
          </Card>

          <section data-tour="program-access">
            <ProgramAccessHub />
          </section>

          {/* Personal Information */}
          <Card className="bg-card border-border animate-fade-in">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-2xl">
                <User className="h-6 w-6 text-primary" />
                Personal Information
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="firstName">First Name</Label>
                  <Input
                    id="firstName"
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    className="bg-background"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="lastName">Last Name</Label>
                  <Input
                    id="lastName"
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    className="bg-background"
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="bg-background"
                />
              </div>
              <Button
                onClick={handleSaveProfile}
                disabled={saving}
                className="bg-gradient-to-r from-primary to-secondary hover:opacity-90"
              >
                {saving ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Saving...
                  </>
                ) : (
                  <>
                    <Save className="mr-2 h-4 w-4" />
                    Save Changes
                  </>
                )}
              </Button>
            </CardContent>
          </Card>

          <Card className="bg-card border-border">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-2xl">
                <Archive className="h-6 w-6 text-muted-foreground" />
                Legacy tools
              </CardTitle>
              <p className="text-sm text-muted-foreground">
                Previous GOALS tools are still available for historical work. New planning should use My GOALS and Plan & Today.
              </p>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              <Button asChild variant="outline">
                <Link to="/goal-history">
                  <History className="mr-2 h-4 w-4" />
                  Goal history
                </Link>
              </Button>
              <Button asChild variant="outline">
                <Link to="/ai-goals">
                  <Sparkles className="mr-2 h-4 w-4" />
                  Legacy AI coach
                </Link>
              </Button>
              <Button asChild variant="outline">
                <Link to="/legacy/time-plans">
                  <Archive className="mr-2 h-4 w-4" />
                  Legacy time plans
                </Link>
              </Button>
            </CardContent>
          </Card>

          <div id="notifications" className="scroll-mt-28"><ProgramNotificationSettings /></div>

          <ProgramCalendarSync />

          <ExecutionNotificationSettings />

          {/* Change Password */}
          <Card className="bg-card border-border animate-fade-in" style={{ animationDelay: '0.1s' }}>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-2xl">
                <Key className="h-6 w-6 text-secondary" />
                Change Password
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="newPassword">New Password</Label>
                <Input
                  id="newPassword"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Enter new password"
                  className="bg-background"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="confirmPassword">Confirm Password</Label>
                <Input
                  id="confirmPassword"
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Confirm new password"
                  className="bg-background"
                />
              </div>
              <Button
                onClick={handleChangePassword}
                disabled={changingPassword || !newPassword || !confirmPassword}
                className="bg-gradient-to-r from-secondary to-accent hover:opacity-90"
              >
                {changingPassword ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Changing Password...
                  </>
                ) : (
                  <>
                    <Key className="mr-2 h-4 w-4" />
                    Change Password
                  </>
                )}
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
};

export default Profile;
