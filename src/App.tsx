import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import Navbar from "./components/Navbar";
import Footer from "./components/Footer";
import ProtectedRoute from "./components/ProtectedRoute";
import AdminRoute from "./components/AdminRoute";
import AccountabilityCoachRoute from "./components/AccountabilityCoachRoute";
import { TimePlanReminderProvider } from "./components/TimePlanReminderProvider";
import Home from "./pages/Home";
import Schedule from "./pages/Schedule";
import GoalsPage from "./pages/GoalsPage";
import Mentorship from "./pages/Mentorship";
import MentorDashboard from "./pages/MentorDashboard";
import AccountabilityChat from "./pages/AccountabilityChat";
import Testimonials from "./pages/Testimonials";
import TestimonialStory from "./pages/TestimonialStory";
import SubmitTestimonial from "./pages/SubmitTestimonial";
import AdminEmail from "./pages/admin/AdminEmail";
import AdminTestimonials from "./pages/admin/AdminTestimonials";
import Contact from "./pages/Contact";
import Auth from "./pages/Auth";
import AuthCallback from "./pages/AuthCallback";
import ForgotPassword from "./pages/ForgotPassword";
import ResetPassword from "./pages/ResetPassword";
import Profile from "./pages/Profile";
import Usage from "./pages/Usage";
import GoalHistory from "./pages/GoalHistory";
import Admin from "./pages/Admin";
import AdminUsage from "./pages/admin/AdminUsage";
import NotFound from "./pages/NotFound";
import TimePlanner from "./pages/TimePlanner";
import TimePlansDashboard from "./pages/TimePlansDashboard";
import Planner from "./pages/Planner";
import MyGoals from "./pages/MyGoals";
import Journey from "./pages/Journey";
import Vision from "./pages/Vision";
import ProgressDashboard from "./pages/ProgressDashboard";
import FormManager from "./pages/admin/FormManager";
import FormBuilder from "./pages/admin/FormBuilder";
import FormAnalytics from "./pages/admin/FormAnalytics";
import AdminApplications from "./pages/admin/AdminApplications";
import PublicForm from "./pages/PublicForm";
import ApplicantPortal from "./pages/ApplicantPortal";
import ReferralRedirect from "./pages/ReferralRedirect";
import SponsorshipRedirect from "./pages/SponsorshipRedirect";
import AdminAppearance from "./pages/admin/AdminAppearance";
import AdminProgramSettings from "./pages/admin/AdminProgramSettings";
import AdminPeopleRoles from "./pages/admin/AdminPeopleRoles";
import AdminCommunications from "./pages/admin/AdminCommunications";
import AdminSponsorships from "./pages/admin/AdminSponsorships";
import { UiModeProvider } from "./components/UiModeProvider";
import { ScrollToTop } from "./components/ScrollToTop";
import { GuidedTourProvider } from "./components/GuidedTourProvider";

const queryClient = new QueryClient();

const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <UiModeProvider>
      <BrowserRouter>
        <GuidedTourProvider>
        <div className="min-h-screen bg-background text-foreground">
          <ScrollToTop />
          <Navbar />
          <Routes>
              <Route path="/auth" element={<Auth />} />
              <Route path="/auth/callback" element={<AuthCallback />} />
              <Route path="/forgot-password" element={<ForgotPassword />} />
              <Route path="/reset-password" element={<ResetPassword />} />
              <Route path="/apply/:slug" element={<PublicForm />} />
              <Route path="/applicant-portal" element={<ApplicantPortal />} />
              <Route path="/r/:code" element={<ReferralRedirect />} />
              <Route path="/s/:code" element={<SponsorshipRedirect />} />
              <Route path="/" element={<Home />} />
              <Route path="/schedule" element={<Schedule />} />
              <Route path="/ai-goals" element={<ProtectedRoute><GoalsPage /></ProtectedRoute>} />
              <Route path="/my-goals" element={<ProtectedRoute><MyGoals /></ProtectedRoute>} />
              <Route path="/journey" element={<ProtectedRoute><Journey /></ProtectedRoute>} />
              <Route path="/vision" element={<ProtectedRoute><Vision /></ProtectedRoute>} />
              <Route path="/progress" element={<ProtectedRoute><ProgressDashboard /></ProtectedRoute>} />
              <Route path="/plan" element={<ProtectedRoute><Planner /></ProtectedRoute>} />
              <Route path="/mentorship" element={<ProtectedRoute><Mentorship /></ProtectedRoute>} />
              <Route path="/testimonials" element={<Testimonials />} />
              <Route path="/testimonials/:id" element={<TestimonialStory />} />
              <Route path="/testimonials/submit" element={<SubmitTestimonial />} />
              <Route path="/admin/email" element={<AdminRoute><AdminEmail /></AdminRoute>} />
              <Route path="/admin/testimonials" element={<AdminRoute><AdminTestimonials /></AdminRoute>} />
              <Route path="/contact" element={<Contact />} />
              <Route path="/profile" element={<ProtectedRoute><Profile /></ProtectedRoute>} />
              <Route path="/usage" element={<ProtectedRoute><Usage /></ProtectedRoute>} />
              <Route path="/goal-history" element={<ProtectedRoute><GoalHistory /></ProtectedRoute>} />
              <Route path="/time-planner" element={<ProtectedRoute><Navigate to="/plan" replace /></ProtectedRoute>} />
              <Route path="/time-plans" element={<ProtectedRoute><Navigate to="/plan" replace /></ProtectedRoute>} />
              <Route
                path="/legacy/time-planner"
                element={
                  <ProtectedRoute>
                    <TimePlanReminderProvider>
                      <TimePlanner />
                    </TimePlanReminderProvider>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/legacy/time-plans"
                element={
                  <ProtectedRoute>
                    <TimePlanReminderProvider>
                      <TimePlansDashboard />
                    </TimePlanReminderProvider>
                  </ProtectedRoute>
                }
              />
              <Route path="/todo" element={<ProtectedRoute><Planner initialView="today" /></ProtectedRoute>} />
              <Route path="/accountability/chat" element={<ProtectedRoute><AccountabilityChat /></ProtectedRoute>} />
              <Route path="/coach-dashboard" element={<AccountabilityCoachRoute><MentorDashboard /></AccountabilityCoachRoute>} />
              <Route path="/mentor-dashboard" element={<Navigate to="/coach-dashboard" replace />} />
              <Route path="/admin" element={<AdminRoute><Admin /></AdminRoute>} />
              <Route path="/admin/usage" element={<AdminRoute><AdminUsage /></AdminRoute>} />
              <Route path="/admin/forms" element={<AdminRoute><FormManager /></AdminRoute>} />
              <Route path="/admin/applications" element={<AdminRoute><AdminApplications /></AdminRoute>} />
              <Route path="/admin/forms/:formId/edit" element={<AdminRoute><FormBuilder /></AdminRoute>} />
              <Route path="/admin/forms/:formId/analytics" element={<AdminRoute><FormAnalytics /></AdminRoute>} />
              <Route path="/admin/appearance" element={<AdminRoute><AdminAppearance /></AdminRoute>} />
              <Route path="/admin/settings" element={<AdminRoute><AdminProgramSettings /></AdminRoute>} />
              <Route path="/admin/people" element={<AdminRoute><AdminPeopleRoles /></AdminRoute>} />
              <Route path="/admin/communications" element={<AdminRoute><AdminCommunications /></AdminRoute>} />
              <Route path="/admin/sponsorships" element={<AdminRoute><AdminSponsorships /></AdminRoute>} />
              {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
              <Route path="*" element={<NotFound />} />
          </Routes>
          <Footer />
        </div>
        </GuidedTourProvider>
      </BrowserRouter>
      </UiModeProvider>
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;