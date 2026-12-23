import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// How the app looks on this device. It is not tied to an account.
@immutable
class Appearance {
  const Appearance({this.mode = ThemeMode.system, this.glass = false});

  final ThemeMode mode;
  final bool glass;

  Appearance copyWith({ThemeMode? mode, bool? glass}) =>
      Appearance(mode: mode ?? this.mode, glass: glass ?? this.glass);

  Brightness brightness(Brightness system) => switch (mode) {
        ThemeMode.system => system,
        ThemeMode.light => Brightness.light,
        ThemeMode.dark => Brightness.dark,
      };

  String encode() => '${mode.name},${glass ? 'glass' : 'solid'}';

  static Appearance decode(String? saved) {
    final [mode, ...rest] = (saved ?? '').split(',');
    return Appearance(
      mode: ThemeMode.values.asNameMap()[mode] ?? ThemeMode.system,
      glass: rest.contains('glass'),
    );
  }
}

const _storage = FlutterSecureStorage();
const _key = 'delta.appearance';

/// Read before the first frame, so the app never opens in the wrong theme.
Future<Appearance> loadAppearance() async {
  try {
    return Appearance.decode(await _storage.read(key: _key).timeout(const Duration(seconds: 2)));
  } catch (_) {
    return const Appearance();
  }
}

final initialAppearanceProvider = Provider<Appearance>((ref) => const Appearance());

final appearanceProvider =
    NotifierProvider<AppearanceNotifier, Appearance>(AppearanceNotifier.new);

class AppearanceNotifier extends Notifier<Appearance> {
  @override
  Appearance build() => ref.watch(initialAppearanceProvider);

  void setMode(ThemeMode mode) => _change(state.copyWith(mode: mode));

  void setGlass(bool glass) => _change(state.copyWith(glass: glass));

  void _change(Appearance next) {
    state = next;
    _storage.write(key: _key, value: next.encode()).ignore();
  }
}
