import React from 'react';
import {SafeAreaView, ScrollView, StyleSheet, Text, Pressable} from 'react-native';

interface State {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<
  {children: React.ReactNode},
  State
> {
  override state: State = {error: null};

  static getDerivedStateFromError(error: Error): State {
    return {error};
  }

  override render() {
    if (this.state.error) {
      return (
        <SafeAreaView style={s.root}>
          <ScrollView contentContainerStyle={s.scroll}>
            <Text style={s.title}>Something went wrong</Text>
            <Text style={s.msg}>{this.state.error.message}</Text>
            <Text style={s.stack}>{this.state.error.stack}</Text>
            <Pressable style={s.btn} onPress={() => this.setState({error: null})}>
              <Text style={s.btnText}>Try again</Text>
            </Pressable>
          </ScrollView>
        </SafeAreaView>
      );
    }
    return this.props.children;
  }
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#0b0b0b'},
  scroll: {padding: 20, flexGrow: 1},
  title: {fontSize: 18, fontWeight: '700', color: '#d45', marginBottom: 12},
  msg: {fontSize: 14, color: '#f2f2f2', marginBottom: 16, lineHeight: 20},
  stack: {fontSize: 10, color: '#555', fontFamily: 'monospace', lineHeight: 14, marginBottom: 24},
  btn: {backgroundColor: '#222', borderRadius: 6, padding: 12, alignItems: 'center'},
  btnText: {color: '#f2f2f2', fontSize: 14},
});
