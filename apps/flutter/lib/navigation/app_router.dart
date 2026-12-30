import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../core/telemetry.dart';
import '../core/theme/app_colors.dart';
import '../core/theme/app_spacing.dart';
import '../core/theme/app_typography.dart';
import '../features/auth/auth_provider.dart';
import '../features/auth/screens/forgot_password_screen.dart';
import '../features/auth/screens/sign_in_screen.dart';
import '../features/auth/screens/splash_screen.dart';
import '../features/auth/screens/welcome_screen.dart';
import '../features/discovery/screens/discovery_screen.dart';
import '../features/live_match/live_match_api.dart';
import '../features/live_match/screens/live_entry_screen.dart';
import '../features/live_match/screens/live_partner_preview_screen.dart';
import '../features/live_match/screens/live_room_screen.dart';
import '../features/live_match/screens/live_searching_screen.dart';
import '../features/matches_chat/matches_provider.dart';
import '../features/matches_chat/screens/chat_screen.dart';
import '../features/matches_chat/screens/matches_list_screen.dart';
import '../features/onboarding/screens/birth_date_screen.dart';
import '../features/onboarding/screens/identity_screen.dart';
import '../features/onboarding/screens/name_screen.dart';
import '../features/profile/profile_provider.dart';
import '../features/profile/screens/profile_edit_screen.dart';
import '../features/profile/screens/profile_view_screen.dart';
import '../features/profile/screens/verification_screen.dart';
import '../features/safety/screens/blocked_users_screen.dart';
import '../features/safety/screens/community_guidelines_screen.dart';
import '../features/safety/screens/report_user_screen.dart';
import '../features/settings/screens/settings_screen.dart';
import '../features/wallet/screens/plans_screen.dart';
import '../features/wallet/screens/token_packages_screen.dart';
import '../features/wallet/screens/transaction_history_screen.dart';
import '../features/wallet/screens/wallet_home_screen.dart';
import '../shared/widgets/glass_pane.dart';

final appRouterProvider = Provider<GoRouter>((ref) {
  // Only the status. Refreshing on every account change would undo a screen that
  // closes itself at the same moment, as the profile editor does after a save.
  final authNotifier = ValueNotifier<AuthStatus>(ref.read(authProvider).status);
  ref.listen<AuthState>(authProvider, (_, next) => authNotifier.value = next.status);
  ref.onDispose(authNotifier.dispose);

  final router = GoRouter(
    initialLocation: '/welcome',
    refreshListenable: authNotifier,
    redirect: (context, state) {
      final status = authNotifier.value;
      final loc = state.matchedLocation;

      if (status == AuthStatus.unknown || status == AuthStatus.unreachable) {
        return loc == '/splash' ? null : '/splash';
      }

      const authRoutes = {'/welcome', '/signin', '/forgot-password'};
      if (status == AuthStatus.unauthenticated) {
        return authRoutes.contains(loc) ? null : '/welcome';
      }

      if (status == AuthStatus.onboarding) {
        return loc.startsWith('/onboarding') ? null : '/onboarding/name';
      }

      if (loc == '/splash' || authRoutes.contains(loc) || loc.startsWith('/onboarding')) {
        return '/discover';
      }
      return null;
    },
    routes: [
      _Screen(
        path: '/splash',
        builder: (_, _) => const SplashScreen(),
      ),
      _Screen(path: '/welcome', builder: (_, _) => const WelcomeScreen()),
      _Screen(
        path: '/signin',
        builder: (_, state) => SignInScreen(
          startWithSignUp: state.uri.queryParameters['mode'] == 'signup',
        ),
      ),
      _Screen(path: '/forgot-password', builder: (_, _) => const ForgotPasswordScreen()),
      _Screen(path: '/onboarding/name', builder: (_, _) => const OnboardingNameScreen()),
      _Screen(path: '/onboarding/birth-date', builder: (_, _) => const OnboardingBirthDateScreen()),
      _Screen(path: '/onboarding/identity', builder: (_, _) => const OnboardingIdentityScreen()),
      // With one of your matches. Outside the tabs, since it can start anywhere.
      _Screen(
        path: '/call',
        builder: (_, state) {
          final call = state.extra! as DirectCall;
          return LiveRoomScreen(
            sessionId: call.sessionId,
            token: call.token.token,
            serverUrl: call.token.url,
            partnerId: call.partnerId,
            direct: call,
          );
        },
      ),
      StatefulShellRoute.indexedStack(
        builder: (context, state, shell) =>
            _DeltaTabScaffold(shell: shell, path: state.uri.path),
        branches: [
          StatefulShellBranch(
            routes: [
              _Screen(path: '/discover', builder: (_, _) => const DiscoveryScreen()),
            ],
          ),
          StatefulShellBranch(
            routes: [
              _Screen(
                path: '/matches',
                builder: (_, _) => const MatchesListScreen(),
                routes: [
                  _Screen(
                    path: 'chat/:matchId',
                    builder: (_, state) => ChatScreen(
                      matchId: state.pathParameters['matchId']!,
                    ),
                  ),
                  _Screen(
                    path: 'report/:userId',
                    builder: (_, state) => ReportUserScreen(
                      userId: state.pathParameters['userId']!,
                      matchId: state.uri.queryParameters['matchId'],
                    ),
                  ),
                ],
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              _Screen(
                path: '/live',
                builder: (_, _) => const LiveEntryScreen(),
                routes: [
                  _Screen(
                    path: 'packages',
                    builder: (_, _) => const TokenPackagesScreen(fromLive: true),
                  ),
                  _Screen(
                    path: 'report/:userId',
                    builder: (_, state) => ReportUserScreen(
                      userId: state.pathParameters['userId']!,
                      liveSessionId: state.uri.queryParameters['sessionId'],
                    ),
                  ),
                  _Screen(
                    path: 'searching',
                    builder: (_, state) => LiveSearchingScreen(
                      search: (state.extra as LiveSearch?) ?? const LiveSearch.random(),
                    ),
                  ),
                  _Screen(
                    path: 'preview',
                    builder: (_, state) {
                      final data = (state.extra as Map<String, dynamic>?) ?? const {};
                      return LivePartnerPreviewScreen(
                        sessionId: (data['sessionId'] ?? '').toString(),
                        roomName: (data['roomName'] ?? 'Live room').toString(),
                        interest: data['interest'] as String?,
                        partnerId: data['partnerId'] as String?,
                        search: (data['search'] as LiveSearch?) ?? const LiveSearch.random(),
                      );
                    },
                  ),
                  _Screen(
                    path: 'room',
                    builder: (_, state) {
                      final data = (state.extra as Map<String, dynamic>?) ?? const {};
                      return LiveRoomScreen(
                        sessionId: (data['sessionId'] ?? '').toString(),
                        token: (data['token'] ?? '').toString(),
                        serverUrl: (data['serverUrl'] ?? '').toString(),
                        partnerId: data['partnerId'] as String?,
                        search: (data['search'] as LiveSearch?) ?? const LiveSearch.random(),
                      );
                    },
                  ),
                ],
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              _Screen(
                path: '/wallet',
                builder: (_, _) => const WalletHomeScreen(),
                routes: [
                  _Screen(
                    path: 'packages',
                    builder: (_, _) => const TokenPackagesScreen(),
                  ),
                  _Screen(
                    path: 'plans',
                    builder: (_, _) => const PlansScreen(),
                  ),
                  _Screen(
                    path: 'history',
                    builder: (_, _) => const TransactionHistoryScreen(),
                  ),
                ],
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              _Screen(
                path: '/profile',
                builder: (_, _) => const ProfileViewScreen(),
                routes: [
                  _Screen(path: 'edit', builder: (_, _) => const ProfileEditScreen()),
                  _Screen(path: 'verify', builder: (_, _) => const VerificationScreen()),
                  _Screen(path: 'settings', builder: (_, _) => const SettingsScreen()),
                  _Screen(path: 'blocked', builder: (_, _) => const BlockedUsersScreen()),
                  _Screen(
                    path: 'guidelines',
                    builder: (_, _) => const CommunityGuidelinesScreen(),
                  ),
                ],
              ),
            ],
          ),
        ],
      ),
    ],
  );
  final telemetry = ref.read(telemetryProvider);
  router.routerDelegate.addListener(
    () => telemetry.screen(router.routerDelegate.currentConfiguration.fullPath),
  );
  return router;
});

/// A route shown as a Material page, with the platform's own animation and
/// swipe back.
///
/// go_router picks pages by looking for the MaterialApp of `package:material_ui`.
/// This app uses Flutter's, so left alone it would get pages without either.
class _Screen extends GoRoute {
  _Screen({required super.path, required GoRouterWidgetBuilder builder, super.routes})
      : super(
          pageBuilder: (context, state) => MaterialPage<void>(
            key: state.pageKey,
            name: state.name ?? state.path,
            restorationId: state.pageKey.value,
            child: builder(context, state),
          ),
        );
}

class _DeltaTabScaffold extends ConsumerWidget {
  const _DeltaTabScaffold({required this.shell, required this.path});

  final StatefulNavigationShell shell;
  final String path;

  static const _tabRoots = {'/discover', '/matches', '/live', '/wallet', '/profile'};

  void _open(WidgetRef ref, int index) {
    HapticFeedback.selectionClick();
    ref.read(profileProvider.notifier).refreshVerification();
    // Tapping the current tab goes back to its first screen.
    shell.goBranch(index, initialLocation: index == shell.currentIndex);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final current = shell.currentIndex;
    final unread = ref.watch(
      matchesProvider.select((state) => state.matches.where((m) => m.unread).length),
    );
    return Scaffold(
      // Lists scroll under the bar, which is see-through when it is glass.
      extendBody: true,
      body: shell,
      // Chats, calls and forms get the whole screen.
      bottomNavigationBar: !_tabRoots.contains(path)
          ? null
          : _TabBarSurface(
                tab: current,
                child: SizedBox(
                  height: 68,
                  child: Row(
                    children: [
                      _TabItem(
                        icon: Icons.style_outlined,
                        selectedIcon: Icons.style,
                        label: 'Discover',
                        selected: current == 0,
                        onTap: () => _open(ref, 0),
                      ),
                      _TabItem(
                        icon: Icons.favorite_outline,
                        selectedIcon: Icons.favorite,
                        label: 'Matches',
                        badge: unread,
                        selected: current == 1,
                        onTap: () => _open(ref, 1),
                      ),
                      Expanded(child: Center(child: _LiveButton(onTap: () => _open(ref, 2)))),
                      _TabItem(
                        icon: Icons.account_balance_wallet_outlined,
                        selectedIcon: Icons.account_balance_wallet,
                        label: 'Wallet',
                        selected: current == 3,
                        onTap: () => _open(ref, 3),
                      ),
                      _TabItem(
                        icon: Icons.person_outline,
                        selectedIcon: Icons.person,
                        label: 'Profile',
                        selected: current == 4,
                        onTap: () => _open(ref, 4),
                      ),
                    ],
                  ),
                ),
              ),
    );
  }
}

/// A solid bar along the bottom edge, or a floating pane of glass.
class _TabBarSurface extends StatelessWidget {
  const _TabBarSurface({required this.tab, required this.child});

  /// The open one, of five.
  final int tab;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    if (!AppColors.isGlass) {
      return DecoratedBox(
        decoration: BoxDecoration(
          color: AppColors.surface,
          border: Border(top: BorderSide(color: AppColors.surface3)),
        ),
        child: SafeArea(top: false, child: child),
      );
    }
    return SafeArea(
      top: false,
      minimum: const EdgeInsets.only(bottom: AppSpacing.md),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: AppSpacing.base),
        child: GlassPane(
          borderRadius: BorderRadius.circular(34),
          child: AppColors.isLiquid ? _withDrop(context) : child,
        ),
      ),
    );
  }

  /// A drop of brighter glass that slides to the open tab.
  Widget _withDrop(BuildContext context) {
    return Stack(
      children: [
        Positioned.fill(
          child: AnimatedAlign(
            alignment: Alignment(tab / 2 - 1, 0),
            duration: MediaQuery.disableAnimationsOf(context)
                ? Duration.zero
                : const Duration(milliseconds: 380),
            curve: Curves.easeOutBack,
            child: FractionallySizedBox(
              widthFactor: 1 / 5,
              child: Padding(
                padding: const EdgeInsets.all(5),
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    color: AppColors.surface2,
                    borderRadius: BorderRadius.circular(29),
                    border: AppShadows.rim,
                  ),
                  child: const SizedBox.expand(),
                ),
              ),
            ),
          ),
        ),
        child,
      ],
    );
  }
}

class _LiveButton extends StatelessWidget {
  const _LiveButton({required this.onTap});

  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      label: 'Live',
      button: true,
      child: GestureDetector(
        onTap: onTap,
        child: Container(
          width: 56,
          height: 56,
          decoration: BoxDecoration(
            color: AppColors.live,
            shape: BoxShape.circle,
            border: AppShadows.rim,
          ),
          child: const Icon(Icons.videocam_rounded, color: AppColors.white, size: 28),
        ),
      ),
    );
  }
}

class _TabItem extends StatelessWidget {
  const _TabItem({
    required this.icon,
    required this.selectedIcon,
    required this.label,
    required this.selected,
    required this.onTap,
    this.badge = 0,
  });

  final IconData icon;
  final IconData selectedIcon;
  final String label;
  final bool selected;
  final VoidCallback onTap;
  final int badge;

  @override
  Widget build(BuildContext context) {
    final color = selected ? AppColors.primaryAccent : AppColors.textSecondary;
    return Expanded(
      child: Semantics(
        selected: selected,
        button: true,
        child: InkResponse(
          onTap: onTap,
          radius: 44,
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Badge(
                isLabelVisible: badge > 0,
                label: Text('$badge'),
                backgroundColor: AppColors.primary,
                textColor: AppColors.white,
                child: Icon(selected ? selectedIcon : icon, size: 25, color: color),
              ),
              const SizedBox(height: 4),
              Text(
                label,
                style: AppTypography.caption.copyWith(color: color, fontWeight: FontWeight.w600),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
